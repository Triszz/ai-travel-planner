/**
 * The interest profile form: its state and the checks both sides share.
 *
 * The vocabulary mirrors the API's allow-list (the place dataset's own
 * interests). The API validates again: these checks only avoid a round trip.
 */

/** Exactly the API's vocabulary (`apps/api/src/profile/interests.ts`). */
export const INTERESTS = [
  { value: "architecture", label: "Kiến trúc" },
  { value: "art", label: "Nghệ thuật" },
  { value: "cafe", label: "Cà phê" },
  { value: "culture", label: "Văn hoá" },
  { value: "entertainment", label: "Giải trí" },
  { value: "family", label: "Gia đình" },
  { value: "food", label: "Ẩm thực" },
  { value: "history", label: "Lịch sử" },
  { value: "local_life", label: "Đời sống địa phương" },
  { value: "music", label: "Âm nhạc" },
  { value: "nature", label: "Thiên nhiên" },
  { value: "nightlife", label: "Về đêm" },
  { value: "photography", label: "Chụp ảnh" },
  { value: "religion", label: "Tôn giáo" },
  { value: "shopping", label: "Mua sắm" },
  { value: "street_food", label: "Ăn vỉa hè" },
  { value: "view", label: "Ngắm cảnh" },
] as const;

/** The API's own cap. */
export const MAX_INTERESTS = 8;

export interface ProfileFormState {
  /** What is selected now, echoed back on an error. */
  readonly selected: readonly string[];
  readonly fieldError: string | null;
  readonly error: string | null;
  readonly saved: boolean;
}

export function initialProfileFormState(
  selected: readonly string[] = [],
): ProfileFormState {
  return {
    selected: [...selected],
    fieldError: null,
    error: null,
    saved: false,
  };
}

/**
 * The problem with a selection, or `null`.
 *
 * Duplicates cannot happen through checkboxes, but the action is reachable by
 * a direct POST, so the same rule is checked here as in the API.
 */
export function validateInterests(selected: readonly string[]): string | null {
  const known = new Set<string>(INTERESTS.map((entry) => entry.value));

  if (selected.length > MAX_INTERESTS) {
    return `Chọn tối đa ${MAX_INTERESTS} sở thích.`;
  }

  if (new Set(selected).size !== selected.length) {
    return "Một sở thích bị chọn hai lần.";
  }

  const unknown = selected.filter((value) => !known.has(value));

  if (unknown.length > 0) {
    return `Sở thích không hợp lệ: ${unknown.join(", ")}.`;
  }

  return null;
}
