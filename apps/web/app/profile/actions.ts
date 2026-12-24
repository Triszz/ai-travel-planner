"use server";

import { redirect } from "next/navigation";

import { ApiError, NetworkError, updateProfile } from "../../lib/api";
import { messageForProblem } from "../../lib/problems";
import { getAccessToken } from "../../lib/session";
import {
  initialProfileFormState,
  validateInterests,
} from "../../lib/profile-form";
import type { ProfileFormState } from "../../lib/profile-form";

/**
 * The server action of the interest profile.
 *
 * It re-reads the token from the http-only cookie: an action is reachable by
 * a direct POST, so the page that rendered the form is never the authority.
 * It sends no identity, because the API takes the caller from the token.
 */

export async function saveInterestsAction(
  _previous: ProfileFormState,
  formData: FormData,
): Promise<ProfileFormState> {
  const token = await getAccessToken();

  if (token === null) {
    redirect("/login?next=%2Fprofile");
  }

  // getAll: several checkboxes share one name.
  const selected = formData.getAll("interests").map(String);
  const problem = validateInterests(selected);

  if (problem !== null) {
    return { ...initialProfileFormState(selected), fieldError: problem };
  }

  try {
    const profile = await updateProfile(token, selected);

    // No revalidatePath: the action's returned state is what the form renders,
    // and a router refresh here remounts the form, discarding that state (and
    // with it the confirmation the user needs to see).
    return {
      selected: profile.interests,
      fieldError: null,
      error: null,
      saved: true,
    };
  } catch (error) {
    if (error instanceof ApiError) {
      return {
        ...initialProfileFormState(selected),
        error: messageForProblem(error),
      };
    }

    if (error instanceof NetworkError) {
      return {
        ...initialProfileFormState(selected),
        error: "Không kết nối được tới máy chủ. Kiểm tra mạng rồi thử lại.",
      };
    }

    throw error;
  }
}
