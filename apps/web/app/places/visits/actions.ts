"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  ApiError,
  NetworkError,
  checkIn,
  removeCheckIn,
  removeReview,
  submitReview,
} from "../../../lib/api";
import { getAccessToken } from "../../../lib/session";

/**
 * Records or removes one visit of the signed-in member.
 *
 * The token is re-read from the http-only cookie: an action is reachable by a
 * direct POST, so the form that rendered it is never the authority. No member
 * id is sent, because the API takes the caller from the token.
 */
export async function toggleCheckInAction(formData: FormData): Promise<void> {
  const placeId = String(formData.get("placeId") ?? "");
  const intent = String(formData.get("intent") ?? "check-in");
  const token = await getAccessToken();

  if (token === null) {
    redirect(`/login?next=${encodeURIComponent(`/places/${placeId}`)}`);
  }

  try {
    if (intent === "remove") {
      await removeCheckIn(token, placeId);
    } else {
      await checkIn(token, placeId);
    }
  } catch (error) {
    // A refused write is not silently swallowed: the page is re-rendered from
    // the stored state, and the failure is rethrown so it is visible in the
    // server log rather than looking like a successful write.
    if (error instanceof ApiError || error instanceof NetworkError) {
      revalidatePath(`/places/${placeId}`);
      revalidatePath("/places/mine");
      revalidatePath("/places/visits");
      throw error;
    }

    throw error;
  }

  revalidatePath(`/places/${placeId}`);
  revalidatePath("/places/mine");
  revalidatePath("/places/visits");
}

/**
 * Writes or removes the member's review.
 *
 * Only the rating is forwarded. Whether the member may review is decided by
 * the API from the stored check-in - this action cannot assert it, and a
 * crafted form with `checkedIn=true` in it would change nothing.
 */
export async function submitReviewAction(formData: FormData): Promise<void> {
  const placeId = String(formData.get("placeId") ?? "");
  const intent = String(formData.get("intent") ?? "submit");
  const rawRating = formData.get("rating");
  const token = await getAccessToken();

  if (token === null) {
    redirect(`/login?next=${encodeURIComponent(`/places/${placeId}`)}`);
  }

  try {
    if (intent === "remove") {
      await removeReview(token, placeId);
    } else {
      // The API validates it again: this parse only avoids sending "abc".
      const rating = Number(rawRating);

      await submitReview(token, placeId, rating);
    }
  } catch (error) {
    if (error instanceof ApiError || error instanceof NetworkError) {
      revalidatePath(`/places/${placeId}`);
      throw error;
    }

    throw error;
  }

  revalidatePath(`/places/${placeId}`);
}
