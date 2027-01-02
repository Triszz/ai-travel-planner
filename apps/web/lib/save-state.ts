/**
 * The result of one Save attempt, as the review form shows it.
 *
 * It is returned by the server action instead of a redirect, so a failure
 * keeps the draft, the ETag and the Idempotency-Key of the attempt on screen.
 * The type lives outside the action so the client form can import it without a
 * runtime cycle.
 *
 * The three successful kinds are deliberately separate: only `created` proves
 * that this press made a new publication.
 */

import type { SavePublication } from "./api";
import { formatDate } from "./format";
import type { ViolationView } from "./problems";

export type SaveKind =
  /** Nothing has been sent yet. */
  | "idle"
  /** A 201: this request created the publication. */
  | "created"
  /** A 200 with `Idempotency-Replayed: true`: our own earlier request. */
  | "replayed"
  /** A 200 without that header: the revision was already published. */
  | "already-published"
  /** A deterministic error: nothing was published, retrying may help. */
  | "failed"
  /**
   * The outcome is unknown: a network failure, a deadline, or a request still
   * being processed. The same key must be retried, never a new one.
   */
  | "uncertain";

export interface SaveState {
  readonly kind: SaveKind;
  /** A Vietnamese sentence for the user, `null` for `idle`. */
  readonly message: string | null;
  /** Seconds the backend asks to wait, from `Retry-After`. */
  readonly retryAfter: string | null;
  /** The backend's validator violations, kept as returned. */
  readonly violations: readonly ViolationView[];
  /** Checks the backend could not run on a saved plan, in Vietnamese. */
  readonly warnings: readonly string[];
  /** The backend's cost extension of a `422`, kept as returned. */
  readonly cost: Record<string, unknown> | null;
  /** The publication this attempt resolved, if the backend returned one. */
  readonly publicationId: string | null;
  /** The group page to open after success; it is a real route. */
  readonly groupId: string | null;
  /**
   * The ETag the backend reported for the revision it saw.
   *
   * The form writes it back into its hidden field, so the next attempt compares
   * against the revision that actually exists instead of the one the page was
   * rendered with. It is `null` when no revision was observed.
   */
  readonly etag: string | null;
  /**
   * Whether the page must be reloaded before trying again.
   *
   * Set when the stored revision moved under us: the rows on screen may no
   * longer be the ones the backend holds, so a retry would either be rejected
   * or save a schedule the user has not seen.
   */
  readonly requiresReload: boolean;
}

export const initialSaveState: SaveState = {
  kind: "idle",
  message: null,
  retryAfter: null,
  violations: [],
  warnings: [],
  cost: null,
  publicationId: null,
  groupId: null,
  etag: null,
  requiresReload: false,
};

/** Whether the attempt ended in a publication the user can see in the group. */
export function isSaved(state: SaveState): boolean {
  return (
    state.kind === "created" ||
    state.kind === "replayed" ||
    state.kind === "already-published"
  );
}

/** Whether the same request may be sent again with the same key. */
export function isRetryable(state: SaveState): boolean {
  return state.kind === "failed" || state.kind === "uncertain";
}

/**
 * A Vietnamese sentence for one validator violation.
 *
 * The backend's own `message` is English and describes an internal check, so it
 * is never shown: the stable `code` decides the sentence, and an unknown code
 * falls back to naming the rule it broke. The codes are the validator's
 * vocabulary (`apps/api/src/plans/domain/validation-result.ts`).
 */
export function violationMessage(violation: ViolationView): string {
  switch (violation.code) {
    case "SCHEDULE_INVALID":
      return "Lịch trình sai cấu trúc: mỗi ngày cần ít nhất một điểm dừng, giờ hợp lệ và kết thúc sau khi bắt đầu.";
    case "BUDGET_EXCEEDED":
      return "Một thành viên vượt mức chi của mình.";
    case "GROUP_BUDGET_EXCEEDED":
      return "Tổng chi phí vượt ngân sách nhóm.";
    case "PLACE_NOT_FOUND":
      return "Một điểm dừng không có trong dữ liệu địa điểm.";
    case "ITEM_NOT_FOUND":
      return "Một mục đã chọn không còn ở địa điểm đó.";
    case "CLOSED":
      return "Một điểm dừng nằm ngoài giờ mở cửa của địa điểm.";
    case "PLACE_NOT_CANDIDATE":
      return "Một địa điểm thiếu giờ mở cửa, giá vé hoặc thực đơn hợp lệ nên không thể đưa vào lịch.";
    case "MEMBER_NOT_ACTIVE":
      return "Một món được gán cho người không còn trong nhóm. Hãy gán lại cho thành viên hiện tại hoặc bỏ điểm dừng đó.";
    case "TRAVEL_TIME":
      return "Khoảng cách giữa hai điểm dừng ngắn hơn thời gian di chuyển, hoặc chưa biết đường đi.";
    case "OUTSIDE_REQUEST":
      return "Một điểm dừng nằm ngoài ngày hoặc khung giờ bạn đã yêu cầu cho chuyến đi.";
    case "RAIN":
      return "Một điểm dừng ngoài trời rơi vào giờ có khả năng mưa cao.";
    case "WEATHER_DATA_MISSING":
      return "Chưa có dự báo thời tiết cho một giờ cần kiểm tra.";
    default:
      return `Lịch trình chưa vượt qua kiểm tra (${violation.code}).`;
  }
}

/** Never says "dry" or "checked": outside the forecast, rain is unknown. */
function rainNotChecked(date: string): string {
  return `Ngày ${formatDate(date)} nằm ngoài dự báo 7 ngày nên chưa kiểm tra được mưa. Hãy xem lại dự báo khi gần đến ngày đi.`;
}

/** The sentences for the warnings stored with a publication. */
export function saveWarnings(publication: SavePublication): string[] {
  return (publication.validator?.warnings ?? []).map(({ code, date }) =>
    code === "WEATHER_OUT_OF_RANGE"
      ? rainNotChecked(date)
      : `Có một mục chưa kiểm tra được (${code}).`,
  );
}

/**
 * The days of a draft whose rain Save will not be able to check.
 *
 * Day 1 of the forecast is `today` (Vietnam), so day 7 is the last one. It is
 * only a notice before pressing Save: the backend decides with its own clock.
 */
export function forecastNotices(
  today: string,
  dates: readonly string[],
): string[] {
  const start = Date.parse(`${today}T00:00:00Z`);

  return [...new Set(dates)]
    .filter((date) => {
      const offset = (Date.parse(`${date}T00:00:00Z`) - start) / 86_400_000;

      return offset < 0 || offset > 6;
    })
    .map(rainNotChecked);
}
