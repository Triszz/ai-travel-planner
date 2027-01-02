"use server";

import { redirect } from "next/navigation";

import {
  ApiError,
  createShortlist,
  getDraft,
  NetworkError,
  RequestTimeoutError,
  saveDraft,
  updateDraft,
} from "../../lib/api";
import type { Schedule, SaveDraftResult } from "../../lib/api";
import { messageForProblem } from "../../lib/problems";
import { initialPlanFormState, validatePlanForm } from "../../lib/plan-form";
import type { PlanFormState, PlanFormValues } from "../../lib/plan-form";
import { todayInVietnam } from "../../lib/validation";
import { getAccessToken } from "../../lib/session";
import { initialSaveState, saveWarnings } from "../../lib/save-state";
import type { SaveState } from "../../lib/save-state";
import { sameSchedule, scheduleFromForm } from "../../lib/schedule-view";

/**
 * The server actions of the two confirmations.
 *
 * Every action re-reads the token from the http-only cookie and re-checks that
 * the user is signed in: an action is reachable by a direct POST, so the page
 * that rendered the form is never the authority.
 */

async function requireToken(): Promise<string> {
  const token = await getAccessToken();

  if (token === null) {
    redirect("/login");
  }

  return token;
}

/**
 * The first kept stop that the backend would reject, if any.
 *
 * It mirrors the two structural rules of the schedule contract that a form can
 * break: every stop needs a place, a date and both times, and the end must be
 * strictly after the start. It is checked before `scheduleFromForm`, because
 * that helper deliberately skips a stop it cannot read.
 */
function firstStopProblem(formData: FormData): string | null {
  const count = Number(formData.get("stopCount") ?? 0);

  for (let index = 0; index < count; index += 1) {
    if (formData.get(`keep-${index}`) === null) {
      continue;
    }

    const placeId = String(formData.get(`placeId-${index}`) ?? "");
    const date = String(formData.get(`date-${index}`) ?? "");
    const startAt = String(formData.get(`startAt-${index}`) ?? "");
    const endAt = String(formData.get(`endAt-${index}`) ?? "");

    if (placeId === "" || date === "" || startAt === "" || endAt === "") {
      return "invalid-stop";
    }

    if (endAt <= startAt) {
      return "time-order";
    }
  }

  return null;
}

/**
 * A Vietnamese sentence for a failed planning request.
 *
 * It starts from `messageForProblem` and adds only what the planning contract
 * knows: a 429 carries `Retry-After`, so the wait it asks for is named instead
 * of a vague "chờ một lát". Nothing from the backend's own text is shown.
 */
function runErrorMessage(error: ApiError): string {
  const message = messageForProblem(error);

  if (error.status === 429) {
    const wait =
      error.metadata.retryAfter !== null
        ? ` Thử lại sau ${error.metadata.retryAfter} giây.`
        : "";

    return `${message}${wait}`;
  }

  return message;
}

/**
 * The planning form: validates, collects the candidates, opens the shortlist.
 *
 * It returns the next form state instead of redirecting on failure, so the
 * page keeps what the user typed. No plan exists yet: the schedule is built
 * only after the user confirms the shortlist.
 *
 * The contract gives this request no `Idempotency-Key`, so every call starts a
 * new run. It is therefore never resent here, and a lost answer is reported as
 * unknown rather than as a failure that invites another press.
 */
export async function startPlanning(
  _previous: PlanFormState,
  formData: FormData,
): Promise<PlanFormState> {
  const token = await requireToken();

  const values: PlanFormValues = {
    prompt: String(formData.get("prompt") ?? ""),
    date: String(formData.get("date") ?? ""),
    groupId: String(formData.get("groupId") ?? ""),
    amountVnd: String(formData.get("amountVnd") ?? ""),
    hoursFrom: String(formData.get("hoursFrom") ?? ""),
    hoursTo: String(formData.get("hoursTo") ?? ""),
    startingPoint: String(formData.get("startingPoint") ?? ""),
    requestId: String(formData.get("requestId") ?? ""),
    mode: String(formData.get("mode") ?? ""),
  };

  // The form is reachable by a direct POST, so it is checked again here.
  const fieldErrors = validatePlanForm(values, todayInVietnam());

  if (Object.keys(fieldErrors).length > 0) {
    return { ...initialPlanFormState(values), fieldErrors };
  }

  const groupId = values.groupId.trim();
  let runId: string;

  try {
    const shortlist = await createShortlist(token, {
      prompt: values.prompt.trim(),
      date: values.date,
      hoursFrom: values.hoursFrom,
      hoursTo: values.hoursTo,
      startingPoint: values.startingPoint.trim(),
      ...(groupId === ""
        ? { amountVnd: Number(values.amountVnd.trim()) }
        : { groupId }),
    });

    runId = shortlist.runId;
  } catch (error) {
    if (error instanceof RequestTimeoutError || error instanceof NetworkError) {
      return {
        ...initialPlanFormState(values),
        phase: "timed-out",
        error:
          error instanceof RequestTimeoutError
            ? `Yêu cầu tìm địa điểm chưa trả về sau ${error.timeoutSeconds} giây. Hệ thống có thể vẫn đang xử lý: hãy chờ một lát, đừng gửi lại ngay vì mỗi lần gửi là một yêu cầu mới.`
            : "Mất kết nối tới máy chủ nên chưa rõ kết quả. Kiểm tra mạng và chờ một lát trước khi gửi lại, vì mỗi lần gửi là một yêu cầu mới.",
      };
    }

    if (error instanceof ApiError && error.code === "GROUP_NOT_FOUND") {
      return {
        ...initialPlanFormState(values),
        fieldErrors: { groupId: messageForProblem(error) },
      };
    }

    if (error instanceof ApiError) {
      return {
        ...initialPlanFormState(values),
        phase: "failed",
        error: runErrorMessage(error),
      };
    }

    throw error;
  }

  redirect(`/plan/shortlist/${encodeURIComponent(runId)}`);
}

/**
 * Confirmation 1: the user pins or removes candidates.
 *
 * The form sends back exactly the stops that survived, so a removed place is
 * absent from the new revision and a pinned one is present.
 *
 * A stale revision is reported with a reload path; it is never merged and
 * never silently retried against a newer ETag.
 *
 * A kept stop that is missing a value or whose end is not after its start is
 * reported, not dropped: `readStop` would otherwise skip it, and the user would
 * see a stop disappear from the itinerary without a word. The backend checks
 * the same rules again on the PATCH.
 */

export async function confirmCandidates(
  previous: { readonly error: string | null; readonly requiresReload: boolean },
  formData: FormData,
): Promise<{
  readonly error: string | null;
  readonly requiresReload: boolean;
}> {
  const token = await requireToken();
  const planId = String(formData.get("planId") ?? "");
  const etag = String(formData.get("etag") ?? "");

  const problem = firstStopProblem(formData);

  if (problem !== null) {
    return { error: problem, requiresReload: false };
  }

  const schedule = scheduleFromForm(formData);

  if (schedule.days.length === 0) {
    return { error: "empty", requiresReload: false };
  }

  try {
    await updateDraft(token, planId, etag, schedule);
  } catch (error) {
    if (error instanceof ApiError) {
      return {
        error: error.code,
        requiresReload:
          error.code === "PLAN_REVISION_CONFLICT" ||
          error.status === 404 ||
          error.status === 412,
      };
    }

    throw error;
  }

  redirect(`/plan/${planId}/review`);
}

/**
 * Confirmation 2: the user reviewed and edited the schedule, then pressed
 * Save.
 *
 * It returns the outcome instead of redirecting, so a failure keeps the draft,
 * its ETag and the Idempotency-Key of the attempt on screen. The invariants are
 * the point of this action:
 *
 * 1. The key comes from the form, which generates one per save intent. It is
 *    never generated here, so a retry of the same request reuses it.
 * 2. The ETag is re-read from the backend, never trusted from the form: a
 *    revision may have been created since the page was rendered.
 * 3. The schedule is PATCHed only when it actually differs from the stored
 *    revision, so re-pressing Save does not inflate the revision number.
 * 4. A conflict is reported, never resolved by overwriting.
 * 5. Only the backend's own answer decides whether a publication was created.
 */
export async function confirmAndSave(
  previous: SaveState,
  formData: FormData,
): Promise<SaveState> {
  const token = await requireToken();
  const planId = String(formData.get("planId") ?? "");
  // The last ETag the backend reported, from the form; the previous attempt's
  // is the fallback, in case a form reset dropped the hidden field.
  const submittedEtag = String(formData.get("etag") ?? "");
  const seenEtag = submittedEtag !== "" ? submittedEtag : (previous.etag ?? "");
  const groupId = String(formData.get("groupId") ?? "");
  const idempotencyKey = String(formData.get("idempotencyKey") ?? "");

  const fail = (
    message: string,
    options: { readonly etag?: string | null; readonly reload?: boolean } = {},
  ): SaveState => ({
    ...initialSaveState,
    kind: "failed",
    message,
    groupId: groupId === "" ? null : groupId,
    etag: options.etag ?? null,
    requiresReload: options.reload ?? false,
  });

  // The page disables Save in these cases; the action checks them again
  // because it is reachable by a direct POST.
  if (groupId === "") {
    return fail(
      "Chọn nhóm trước khi lưu: lịch trình chỉ được chia sẻ trong một nhóm.",
    );
  }

  if (!isIdempotencyKey(idempotencyKey)) {
    return fail(
      "Thiếu mã chống gửi trùng của lần lưu này. Tải lại trang rồi thử lại.",
    );
  }

  const problem = firstStopProblem(formData);

  if (problem !== null) {
    return fail(
      problem === "time-order"
        ? "Có điểm dừng kết thúc không sau lúc bắt đầu. Sửa lại giờ của điểm đó."
        : "Một điểm dừng thiếu giờ hoặc ngày. Nhập lại giờ cho điểm đó.",
    );
  }

  const schedule = scheduleFromForm(formData);

  if (schedule.days.length === 0) {
    return fail("Cần giữ lại ít nhất một điểm dừng.");
  }

  // The backend is the authority on the current revision, not the form.
  let current;

  try {
    current = await getDraft(token, planId);
  } catch (error) {
    if (error instanceof ApiError) {
      return fail(messageForProblem(error));
    }

    return {
      ...initialSaveState,
      kind: "uncertain",
      message:
        "Không đọc lại được bản nháp. Kết quả lần lưu này chưa rõ: hãy tải lại trang trước khi thử lại.",
      groupId,
    };
  }

  // A plan that is no longer a draft cannot be edited. It can still be Saved
  // again: the backend answers a retry of the same request with the stored
  // publication, which is how a Save whose answer was lost becomes visible
  // instead of being reported as a dead end.
  if (current.status !== "draft") {
    if (!sameSchedule(current.schedule, schedule)) {
      return fail(
        `Bản nháp không còn ở trạng thái sửa được (${current.status}). Mở lại trang để xem bản mới nhất.`,
        { etag: current.etag, reload: true },
      );
    }

    return finishSave(token, planId, current.etag, idempotencyKey, groupId);
  }

  // The ETag to save with. It only moves forward when the backend confirms a
  // new revision.
  let etag = current.etag;

  // Revision 1 is the unconfirmed draft: the backend refuses to save it
  // (`PLACES_NOT_CONFIRMED`) because confirmation 1 *is* a PATCH. A manual
  // plan has no candidate list to confirm, so an unchanged schedule still
  // needs that PATCH or it could never be saved at all.
  const needsConfirmation = current.revision < 2;
  const scheduleChanged = !sameSchedule(current.schedule, schedule);

  if (scheduleChanged || needsConfirmation) {
    // An edit on top of someone else's revision would silently overwrite it.
    if (scheduleChanged && seenEtag !== "" && seenEtag !== current.etag) {
      return fail(
        "Bản nháp đã thay đổi ở nơi khác kể từ khi bạn mở trang này. Hãy tải lại và xem lại bản mới nhất trước khi lưu.",
        { etag: current.etag, reload: true },
      );
    }

    try {
      const edited = await updateDraft(token, planId, current.etag, schedule);

      etag = edited.etag;
    } catch (error) {
      // A lost response is not a lost edit: if the stored revision is exactly
      // what we sent, the PATCH did land and only its answer was lost.
      const reconciled = await reconcileEdit(token, planId, schedule);

      if (reconciled !== null) {
        etag = reconciled;
      } else if (error instanceof ApiError && error.status === 412) {
        return fail(
          "Bản nháp đã thay đổi ở nơi khác. Hãy tải lại và xem lại bản mới nhất trước khi lưu.",
          { reload: true },
        );
      } else if (error instanceof ApiError) {
        return fail(messageForProblem(error), { etag: current.etag });
      } else {
        return {
          ...initialSaveState,
          kind: "uncertain",
          message:
            "Không rõ bản sửa đã được lưu hay chưa. Tải lại trang để xem bản nháp mới nhất, rồi lưu lại nếu cần.",
          groupId,
          etag: current.etag,
        };
      }
    }
  }

  return finishSave(token, planId, etag, idempotencyKey, groupId);
}

/**
 * Sends the Save request and turns its answer into a state.
 *
 * It is one function so the published-plan path and the normal path cannot
 * drift apart: both must send the same headers, and both must classify the
 * three success cases the same way.
 */
async function finishSave(
  token: string,
  planId: string,
  etag: string,
  idempotencyKey: string,
  groupId: string,
): Promise<SaveState> {
  let result;

  try {
    result = await saveDraft(token, planId, etag, idempotencyKey);
  } catch (error) {
    return saveErrorState(error, groupId, etag);
  }

  return savedState(result, groupId, etag);
}

/**
 * What a successful Save call means, told apart by the backend's own answer.
 *
 * A `201` is the only outcome that proves this press created a publication. A
 * `200` replayed our earlier request, or found the revision already published
 * by another key; both are successes, and neither is reported as new.
 */
function savedState(
  result: SaveDraftResult,
  groupId: string,
  etag: string,
): SaveState {
  const { publicationId } = result.publication;
  const base = {
    ...initialSaveState,
    groupId,
    etag,
    publicationId,
    warnings: saveWarnings(result.publication),
  };

  switch (result.outcome) {
    case "created":
      return {
        ...base,
        kind: "created",
        message: "Đã lưu và chia sẻ lịch trình cho nhóm.",
      };
    case "replayed":
      return {
        ...base,
        kind: "replayed",
        message:
          "Yêu cầu trước đã lưu thành công; backend trả lại đúng kết quả đó, không tạo thêm bản chia sẻ mới.",
      };
    case "already-published":
      return {
        ...base,
        kind: "already-published",
        message:
          "Bản này đã được chia sẻ cho nhóm từ trước. Không có bản chia sẻ mới nào được tạo.",
      };
  }
}

/**
 * The ETag of the stored revision, when it already equals what we sent.
 *
 * It is the only safe way to continue after a lost PATCH response: anything
 * else would either overwrite a newer revision or publish a stale one.
 */
async function reconcileEdit(
  token: string,
  planId: string,
  sent: Schedule,
): Promise<string | null> {
  try {
    const latest = await getDraft(token, planId);

    return sameSchedule(latest.schedule, sent) ? latest.etag : null;
  } catch {
    return null;
  }
}

/**
 * The state of a failed Save call.
 *
 * The distinction that matters is whether the same key may be retried:
 * `uncertain` for a lost answer or a request still in progress (the publication
 * may exist), `failed` for a definite rejection.
 */
function saveErrorState(
  error: unknown,
  groupId: string,
  etag: string,
): SaveState {
  // A problem may carry the ETag of the revision it is about; it is newer than
  // the one we sent, so the form keeps it and the next attempt compares
  // against the stored revision instead of a stale one.
  const base = { ...initialSaveState, groupId, etag };

  if (error instanceof ApiError) {
    if (error.code === "IDEMPOTENCY_REQUEST_IN_PROGRESS") {
      return {
        ...base,
        kind: "uncertain",
        retryAfter: error.metadata.retryAfter,
        message:
          "Yêu cầu trước đang được xử lý. Chờ một lát rồi bấm Lưu lại: mã chống gửi trùng được giữ nguyên, nên không tạo thêm bản chia sẻ.",
      };
    }

    if (error.code === "IDEMPOTENCY_KEY_REUSED") {
      return {
        ...base,
        kind: "failed",
        requiresReload: true,
        message:
          "Mã chống gửi trùng này đã được dùng cho một yêu cầu khác. Tải lại trang để bắt đầu một lần lưu mới.",
      };
    }

    if (error.status === 412) {
      return {
        ...base,
        etag: error.metadata.etag ?? etag,
        kind: "failed",
        requiresReload: true,
        message:
          "Bản nháp đã thay đổi ở nơi khác. Hãy tải lại và xem lại bản mới nhất trước khi lưu.",
      };
    }

    if (error.status === 422) {
      return {
        ...base,
        kind: "failed",
        message: messageForProblem(error),
        violations: error.violations,
        cost: error.cost,
      };
    }

    if (error.status === 429) {
      return {
        ...base,
        kind: "failed",
        retryAfter: error.metadata.retryAfter,
        message:
          error.metadata.retryAfter === null
            ? messageForProblem(error)
            : `${messageForProblem(error)} Thử lại sau ${error.metadata.retryAfter} giây.`,
      };
    }

    return { ...base, kind: "failed", message: messageForProblem(error) };
  }

  if (error instanceof NetworkError || error instanceof RequestTimeoutError) {
    return {
      ...base,
      kind: "uncertain",
      message:
        "Không nhận được trả lời từ máy chủ: lần lưu này có thể đã thành công. Bấm Lưu lại với cùng mã chống gửi trùng để backend trả về kết quả cũ thay vì tạo bản mới.",
    };
  }

  // Anything else is a bug, not a user state; never show it as success.
  return {
    ...base,
    kind: "failed",
    message: "Yêu cầu không được xử lý. Hãy tải lại trang và thử lại.",
  };
}

/** A key that is safe to send as `Idempotency-Key`: printable ASCII, 1–128. */
function isIdempotencyKey(value: string): boolean {
  return /^[\x20-\x7e]{1,128}$/.test(value);
}

/** Reads the draft for a page, so the page and the action agree on the ETag. */
export async function loadDraftAction(planId: string) {
  const token = await requireToken();

  return getDraft(token, planId);
}
