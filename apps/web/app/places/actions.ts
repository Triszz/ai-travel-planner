"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  ApiError,
  NetworkError,
  removeSavedPlace,
  savePlace,
} from "../../lib/api";
import { getAccessToken } from "../../lib/session";

/**
 * Saves or removes one place on the signed-in member's want-to-go list.
 *
 * The token is re-read from the http-only cookie: an action is reachable by a
 * direct POST, so the form that rendered it is never the authority. No member
 * id is sent, because the API takes the caller from the token.
 *
 * The place id is the only input, and the API validates it again: an unknown
 * place is a `404`, a malformed one a `400`.
 */
export async function toggleSavedPlaceAction(
  formData: FormData,
): Promise<void> {
  const placeId = String(formData.get("placeId") ?? "");
  const intent = String(formData.get("intent") ?? "save");
  const token = await getAccessToken();

  if (token === null) {
    redirect(`/login?next=${encodeURIComponent(`/places/${placeId}`)}`);
  }

  try {
    if (intent === "remove") {
      await removeSavedPlace(token, placeId);
    } else {
      await savePlace(token, placeId);
    }
  } catch (error) {
    // A refused write is not silently swallowed: the page is re-rendered from
    // the stored state, and the failure is rethrown so it is visible in the
    // server log rather than looking like a successful save.
    if (error instanceof ApiError || error instanceof NetworkError) {
      revalidatePath(`/places/${placeId}`);
      revalidatePath("/places/mine");
      throw error;
    }

    throw error;
  }

  // The detail page shows the current state of the button and the list page
  // shows the entry, so both are refreshed from the database.
  revalidatePath(`/places/${placeId}`);
  revalidatePath("/places/mine");
}
