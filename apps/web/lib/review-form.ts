/**
 * The star rating of a review.
 *
 * The vocabulary is the brief's: 1 to 5 stars. The checks live here, away from
 * Next, so they can be tested directly - and the server repeats them, because
 * a form is not an authority.
 */

export const MIN_RATING = 1;
export const MAX_RATING = 5;

/** The five choices, high to low, as a star picker shows them. */
export const RATINGS: readonly number[] = [5, 4, 3, 2, 1];

/**
 * Reads a rating from a form value.
 *
 * Returns the number, or `null` when it is not a whole star from 1 to 5.
 * `Number("")` is `0` and `Number("  ")` is `0`, so a blank field is refused
 * explicitly instead of being read as a rating of zero.
 */
export function parseRating(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw >= MIN_RATING && raw <= MAX_RATING
      ? raw
      : null;
  }

  if (typeof raw !== "string" || raw.trim() === "") {
    return null;
  }

  const value = Number(raw);

  return Number.isInteger(value) && value >= MIN_RATING && value <= MAX_RATING
    ? value
    : null;
}

/** The message a refused rating shows, or `null` when it is fine. */
export function validateRating(raw: unknown): string | null {
  if (parseRating(raw) !== null) {
    return null;
  }

  return `Chọn số sao từ ${MIN_RATING} đến ${MAX_RATING}.`;
}

/** The label of a rating, for a review that is displayed. */
export function ratingLabel(rating: number): string {
  return `${rating}/${MAX_RATING} sao`;
}

/** The stars as text, for a screen reader or a plain list. */
export function ratingStars(rating: number): string {
  const filled = Math.max(0, Math.min(MAX_RATING, Math.round(rating)));

  return "★".repeat(filled) + "☆".repeat(MAX_RATING - filled);
}
