/**
 * Presentation helpers for Travel Companions.
 *
 * Pure functions only, so they can be tested without a browser or a server,
 * the same way `manual-mode.ts` and `plan-editors.ts` are.
 */

import type { CompanionReportCategory } from "./companions-api";

/** The Vietnamese label of a report category. */
export const REPORT_CATEGORY_LABELS: Record<CompanionReportCategory, string> = {
  harassment: "Quấy rối",
  spam: "Spam",
  impersonation: "Mạo danh",
  inappropriate: "Nội dung không phù hợp",
  other: "Khác",
};

/**
 * A score as a short band, for the badge next to a candidate.
 *
 * The bands are display only: the number itself comes from the API and is
 * never recomputed here, so the UI cannot disagree with the stored score.
 */
export function scoreBand(score: number): "high" | "medium" | "low" {
  if (score >= 60) {
    return "high";
  }

  return score >= 30 ? "medium" : "low";
}

/** The text of the opt-in switch, which always states the stored state. */
export function optInLabel(optedIn: boolean): string {
  return optedIn ? "Đang tham gia" : "Chưa tham gia";
}

/**
 * The empty-state message for a candidate list.
 *
 * It distinguishes the two genuinely different reasons a list is empty: the
 * member has not opted in (so nothing is searched), or the search ran and
 * found nobody.
 */
export function candidatesEmptyMessage(optedIn: boolean): string {
  return optedIn
    ? "Chưa có thành viên nào phù hợp. Hãy thử lại sau khi có thêm người tham gia."
    : "Hãy tham gia Travel Companions để xem những người đồng hành tiềm năng.";
}
