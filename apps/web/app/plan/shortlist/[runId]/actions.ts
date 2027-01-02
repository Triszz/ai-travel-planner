"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  ApiError,
  confirmShortlist,
  generateSchedule,
  getGeneratedSchedule,
  NetworkError,
  RequestTimeoutError,
  updateShortlist,
} from "../../../../lib/api";
import type { ShortlistAction } from "../../../../lib/api";
import { messageForProblem } from "../../../../lib/problems";
import { requireAccessToken } from "../../../../lib/session";
import {
  confirmationKey,
  initialShortlistActionState,
  scheduleKey,
} from "../../../../lib/shortlist";
import type { ShortlistActionState } from "../../../../lib/shortlist";
import { isValidUuid } from "../../../../lib/validation";

/**
 * The server actions of the shortlist page.
 *
 * Each one re-reads the session, because an action is reachable by a direct
 * POST. None of them sends candidates, scores or places: the backend only
 * accepts the id of a candidate it collected itself.
 */

const ACTIONS: readonly string[] = ["remove", "pin", "restore"];

function pathOf(runId: string): string {
  return `/plan/shortlist/${runId}`;
}

function failed(
  error: string,
  options: Partial<ShortlistActionState> = {},
): ShortlistActionState {
  return { ...initialShortlistActionState, error, ...options };
}

/** The state of a failed call; anything unexpected is thrown on. */
function failureOf(error: unknown): ShortlistActionState {
  if (error instanceof RequestTimeoutError || error instanceof NetworkError) {
    return failed(
      "Chưa nhận được câu trả lời từ máy chủ. Yêu cầu có thể vẫn đang được xử lý: hãy tải lại trang để xem trạng thái mới nhất.",
      { requiresReload: true, uncertain: true },
    );
  }

  if (error instanceof ApiError) {
    return failed(messageForProblem(error), {
      requiresReload:
        error.status === 404 || error.status === 409 || error.status === 412,
      uncertain: error.code === "IDEMPOTENCY_REQUEST_IN_PROGRESS",
    });
  }

  throw error;
}

/** Removes, pins or restores one place. */
export async function changeCandidate(
  _previous: ShortlistActionState,
  formData: FormData,
): Promise<ShortlistActionState> {
  const runId = String(formData.get("runId") ?? "");
  const action = String(formData.get("action") ?? "");

  if (!isValidUuid(runId) || !ACTIONS.includes(action)) {
    return failed("Thao tác không hợp lệ. Hãy tải lại trang.");
  }

  const token = await requireAccessToken(pathOf(runId));

  try {
    await updateShortlist(token, runId, String(formData.get("etag") ?? ""), [
      {
        candidateId: String(formData.get("candidateId") ?? ""),
        action: action as ShortlistAction,
      },
    ]);
  } catch (error) {
    return failureOf(error);
  }

  revalidatePath(pathOf(runId));

  return initialShortlistActionState;
}

/** Confirmation 1: freezes the 8 to 12 selected places. */
export async function confirmSelection(
  _previous: ShortlistActionState,
  formData: FormData,
): Promise<ShortlistActionState> {
  const runId = String(formData.get("runId") ?? "");
  const etag = String(formData.get("etag") ?? "");

  if (!isValidUuid(runId) || etag === "") {
    return failed("Thao tác không hợp lệ. Hãy tải lại trang.");
  }

  const token = await requireAccessToken(pathOf(runId));

  try {
    await confirmShortlist(token, runId, etag, confirmationKey(etag));
  } catch (error) {
    return failureOf(error);
  }

  revalidatePath(pathOf(runId));

  return initialShortlistActionState;
}

/**
 * Stage 2: builds the schedule, then opens the draft.
 *
 * The key depends only on the run, so a retry after a failure, a timeout or a
 * reload is always the same logical request and cannot create a second plan.
 */
export async function createSchedule(
  _previous: ShortlistActionState,
  formData: FormData,
): Promise<ShortlistActionState> {
  const runId = String(formData.get("runId") ?? "");

  if (!isValidUuid(runId)) {
    return failed("Thao tác không hợp lệ. Hãy tải lại trang.");
  }

  const token = await requireAccessToken(pathOf(runId));
  let planId: string;

  try {
    planId = (await generateSchedule(token, runId, scheduleKey(runId))).planId;
  } catch (error) {
    if (
      !(error instanceof ApiError) ||
      error.code !== "SCHEDULE_ALREADY_GENERATED"
    ) {
      // The attempt moved the stored status, so the page is re-read with it.
      revalidatePath(pathOf(runId));

      return failureOf(error);
    }

    try {
      planId = (await getGeneratedSchedule(token, runId)).planId;
    } catch (readError) {
      return failureOf(readError);
    }
  }

  redirect(`/plan/${planId}/candidates?runId=${encodeURIComponent(runId)}`);
}
