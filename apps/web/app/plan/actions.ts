"use server";

import { redirect } from "next/navigation";

import {
  ApiError,
  createDraft,
  getDraft,
  getGroup,
  NetworkError,
  RequestTimeoutError,
  runAgent,
  saveDraft,
  updateDraft,
} from "../../lib/api";
import type {
  PlanningRunResult,
  Schedule,
  SaveDraftResult,
} from "../../lib/api";
import { messageForProblem } from "../../lib/problems";
import { initialPlanFormState, validatePlanForm } from "../../lib/plan-form";
import type { PlanFormState, PlanFormValues } from "../../lib/plan-form";
import { isValidUuid, todayInVietnam } from "../../lib/validation";
import { getAccessToken } from "../../lib/session";
import { initialSaveState } from "../../lib/save-state";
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
 * The planning form: validates, starts the agent run, and stores its draft.
 *
 * It returns the next form state instead of redirecting on failure, so the
 * page can show the messages and keep the prompt, the date and the group the
 * user typed. Only a successful run redirects, to confirmation 1.
 *
 * A run that returns a draft the backend did not fully validate is not stored
 * yet: its warnings are shown, and the user confirms before `POST /plans` is
 * called with that draft.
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
    hoursFrom: String(formData.get("hoursFrom") ?? ""),
    hoursTo: String(formData.get("hoursTo") ?? ""),
    startingPoint: String(formData.get("startingPoint") ?? ""),
    requestId: String(formData.get("requestId") ?? ""),
    mode: String(formData.get("mode") ?? ""),
  };

  // Old browser sessions or direct POSTs without a valid key are refused
  // before the expensive run; the backend validation is the same pattern.
  const IDEMPOTENCY_KEY_PATTERN = /^[\x20-\x7e]{1,128}$/;
  const idempotencyKey = String(formData.get("idempotencyKey") ?? "");
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    return {
      ...initialPlanFormState(values),
      phase: "failed",
      error: "Invalid or missing Idempotency-Key.",
    };
  }

  // The second step: the user confirmed an incomplete draft. Nothing is
  // re-run, the draft the first step produced is stored as it is. `intent` is
  // what decides it: the hidden draft field is in the same form as the primary
  // button, so pressing that button must still start a new run.
  const confirmedDraft =
    formData.get("intent") === "confirm"
      ? String(formData.get("draft") ?? "")
      : "";

  if (confirmedDraft !== "") {
    // The group can still be edited while the draft is shown, so it is
    // checked again before it is attached to the plan.
    const groupId = values.groupId.trim();

    if (!isValidUuid(groupId)) {
      return {
        ...initialPlanFormState(values),
        fieldErrors: {
          groupId:
            "Chọn một nhóm trong danh sách nhóm của bạn trước khi lập lịch trình.",
        },
      };
    }

    let schedule: Schedule;

    try {
      schedule = JSON.parse(confirmedDraft) as Schedule;
    } catch {
      return {
        ...initialPlanFormState(values),
        phase: "failed",
        error: "Bản nháp không đọc được. Hãy lập lại lịch trình.",
      };
    }

    return createPlanFromRun(
      token,
      schedule,
      groupId,
      values,
      String(formData.get("runId") ?? ""),
    );
  }

  // The form is reachable by a direct POST, so it is checked again here.
  const fieldErrors = validatePlanForm(values, todayInVietnam());

  if (Object.keys(fieldErrors).length > 0) {
    return { ...initialPlanFormState(values), fieldErrors };
  }

  const prompt = values.prompt.trim();
  const groupId = values.groupId.trim();

  // Fail before the expensive run: a group the caller cannot read is answered
  // with the uniform 404, so this is the same check the run would make.
  try {
    await getGroup(token, groupId);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return {
        ...initialPlanFormState(values),
        fieldErrors: {
          groupId:
            "Không tìm thấy nhóm này, hoặc bạn không còn là thành viên. Chọn lại nhóm ở trang Nhóm.",
        },
      };
    }

    if (error instanceof ApiError || error instanceof NetworkError) {
      return {
        ...initialPlanFormState(values),
        phase: "failed",
        error:
          error instanceof ApiError
            ? messageForProblem(error)
            : "Không kết nối được tới máy chủ. Kiểm tra mạng rồi thử lại.",
      };
    }

    throw error;
  }

  let run: PlanningRunResult;

  try {
    // `idempotencyKey` came from the submitted FormData. A transport retry of
    // the same operation resubmits the same FormData and reuses this exact key.
    run = await runAgent(
      token,
      {
        prompt,
        date: values.date,
        groupId,
        hoursFrom: values.hoursFrom,
        hoursTo: values.hoursTo,
        startingPoint: values.startingPoint.trim(),
      },
      idempotencyKey,
    );
  } catch (error) {
    // A deadline is not an HTTP answer: the run may have completed on the
    // server, so the user is told to wait, not to press the button again.
    if (error instanceof RequestTimeoutError) {
      return {
        ...initialPlanFormState(values),
        phase: "timed-out",
        error: `Yêu cầu lập lịch trình chưa trả về sau ${error.timeoutSeconds} giây. Hệ thống có thể vẫn đang xử lý: hãy chờ một lát rồi kiểm tra lại, đừng gửi lại ngay.`,
      };
    }

    if (error instanceof ApiError || error instanceof NetworkError) {
      return {
        ...initialPlanFormState(values),
        phase: "failed",
        error:
          error instanceof ApiError
            ? runErrorMessage(error)
            : "Không kết nối được tới máy chủ. Kiểm tra mạng rồi thử lại.",
      };
    }

    throw error;
  }

  // No draft means nothing to store: an empty success would hand the next
  // page a plan that does not exist.
  if (run.draft === null) {
    return {
      ...initialPlanFormState(values),
      phase: "failed",
      error:
        "Agent không tạo được lịch trình nào. Thử mô tả ngắn hơn hoặc cụ thể hơn.",
      warnings: run.warnings,
      limitReached: run.limitReached,
    };
  }

  // A draft that the backend did not validate is shown with its warnings,
  // never reported as a finished schedule.
  if (run.status !== "completed" || !run.validated) {
    return {
      values,
      fieldErrors: {},
      error: null,
      phase: "incomplete",
      warnings: run.warnings,
      limitReached: run.limitReached,
      validated: run.validated,
      draft: run.draft,
      runId: run.runId,
      awaitingConfirmation: true,
    };
  }

  return createPlanFromRun(token, run.draft, groupId, values, run.runId);
}

/** Stores a run's draft as the caller's private plan, then opens step 1. */
async function createPlanFromRun(
  token: string,
  schedule: Schedule,
  groupId: string,
  values: PlanFormValues,
  runId: string,
): Promise<PlanFormState> {
  let planId: string;

  try {
    const draft = await createDraft(token, {
      schedule,
      groupId,
      // The trip the plan was made for, so Save validates the revision
      // against the same window and starting point instead of guessing.
      tripDate: values.date,
      hoursFrom: values.hoursFrom,
      hoursTo: values.hoursTo,
      startingPoint: values.startingPoint.trim(),
      // The measured request this draft belongs to, when the page opened one.
      // Both travel together or neither does; the backend stores them on the
      // plan and Save reads them from there.
      ...(values.requestId === ""
        ? {}
        : { requestId: values.requestId, mode: values.mode }),
    });

    planId = draft.planId;
  } catch (error) {
    if (error instanceof ApiError || error instanceof NetworkError) {
      return {
        ...initialPlanFormState(values),
        phase: "failed",
        error:
          error instanceof ApiError
            ? messageForProblem(error)
            : "Không kết nối được tới máy chủ. Kiểm tra mạng rồi thử lại.",
      };
    }

    throw error;
  }

  redirect(`/plan/${planId}/candidates?runId=${encodeURIComponent(runId)}`);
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
  const base = { ...initialSaveState, groupId, etag, publicationId };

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
