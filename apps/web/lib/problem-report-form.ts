/**
 * The problem report form: its state and the checks both sides share.
 *
 * The vocabulary mirrors the API's allow-list (the four categories of the
 * brief). The API validates again: these checks only avoid a round trip.
 *
 * It deliberately imports nothing from `lib/api.ts`: like `profile-form.ts`,
 * it is pure so it can be tested with plain `node --test`.
 */

/** Exactly the API's vocabulary (`apps/api/src/problem-reports`). */
export const PROBLEM_CATEGORIES = [
  { value: "closed", label: "Đã đóng cửa" },
  { value: "wrong-price", label: "Sai giá" },
  { value: "too-far", label: "Quá xa" },
  { value: "not-a-good-fit", label: "Không phù hợp" },
] as const;

export type ProblemCategory = (typeof PROBLEM_CATEGORIES)[number]["value"];

/** The Vietnamese label of a category, or the raw value if unknown. */
export function problemCategoryLabel(category: string): string {
  return (
    PROBLEM_CATEGORIES.find((option) => option.value === category)?.label ??
    category
  );
}

/** The API's own cap on the detail text. */
export const MAX_DETAIL_LENGTH = 1_000;

export interface ProblemReportFormState {
  /** What was typed, echoed back on an error so nothing is lost. */
  readonly category: string;
  readonly detail: string;
  readonly fieldError: string | null;
  readonly error: string | null;
  /** `created` for a new report, `duplicate` when it already existed. */
  readonly result: "created" | "duplicate" | null;
}

export function initialProblemReportFormState(): ProblemReportFormState {
  return {
    category: "",
    detail: "",
    fieldError: null,
    error: null,
    result: null,
  };
}

/**
 * The problem with a category and a detail, or `null`.
 *
 * The action is reachable by a direct POST, so the same rules are checked here
 * as in the API: a known category, and a non-empty bounded detail.
 */
export function validateProblemReport(
  category: string,
  detail: string,
): string | null {
  const known = new Set<string>(
    PROBLEM_CATEGORIES.map((option) => option.value),
  );

  if (category === "") {
    return "Chọn một loại vấn đề.";
  }

  if (!known.has(category)) {
    return `Loại vấn đề không hợp lệ: ${category}.`;
  }

  if (detail.trim() === "") {
    return "Mô tả ngắn gọn vấn đề bạn gặp.";
  }

  if (detail.length > MAX_DETAIL_LENGTH) {
    return `Mô tả tối đa ${MAX_DETAIL_LENGTH} ký tự.`;
  }

  return null;
}
