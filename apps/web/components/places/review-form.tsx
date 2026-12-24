"use client";

import { useState } from "react";

import { SubmitButton } from "../ui/submit-button";
import { RATINGS, ratingStars, validateRating } from "../../lib/review-form";

/**
 * The star rating form of one place.
 *
 * The member is never a field, and neither is a "checked in" flag: the API
 * takes the member from the token and reads the check-in from the database.
 * This form can only send a rating, so it cannot be the thing that decides
 * whether a review is allowed.
 *
 * The page only renders it when the server said `canReview`, but that is a
 * convenience: calling the endpoint directly without a check-in is still
 * refused, and the E2E test does exactly that.
 *
 * Radios, so the stars work without JavaScript and a keyboard can pick one;
 * the client-side check only avoids an obvious round trip.
 */
export function ReviewForm({
  action,
  placeId,
  rating: initialRating,
  isEdit,
}: {
  action: (formData: FormData) => Promise<void>;
  placeId: string;
  /** The review already written, if any. */
  rating?: number;
  isEdit: boolean;
}) {
  const [rating, setRating] = useState<number | null>(initialRating ?? null);
  const clientProblem = rating === null ? null : validateRating(rating);

  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="placeId" value={placeId} />
      <input type="hidden" name="intent" value="submit" />
      <input type="hidden" name="rating" value={rating ?? ""} />

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">Số sao</legend>
        <div className="flex flex-row-reverse items-center justify-end gap-1">
          {RATINGS.map((value) => (
            <label
              key={value}
              className="cursor-pointer text-2xl leading-none text-border has-[:checked]:text-primary has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-primary"
              title={`${value} sao`}
            >
              <input
                type="radio"
                name="rating-choice"
                value={value}
                checked={rating === value}
                onChange={() => setRating(value)}
                className="sr-only"
              />
              <span aria-hidden="true">★</span>
              <span className="sr-only">{value} sao</span>
            </label>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          {rating === null ? "Chưa chọn" : ratingStars(rating)}
        </p>
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton
          pendingLabel="Đang lưu…"
          disabled={clientProblem !== null || rating === null}
        >
          {isEdit ? "Cập nhật đánh giá" : "Gửi đánh giá"}
        </SubmitButton>
      </div>
    </form>
  );
}

/** Removes the member's own review. */
export function RemoveReviewForm({
  action,
  placeId,
}: {
  action: (formData: FormData) => Promise<void>;
  placeId: string;
}) {
  return (
    <form action={action}>
      <input type="hidden" name="placeId" value={placeId} />
      <input type="hidden" name="intent" value="remove" />
      <SubmitButton variant="ghost" pendingLabel="Đang bỏ…">
        Bỏ đánh giá
      </SubmitButton>
    </form>
  );
}
