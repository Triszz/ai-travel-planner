import { notFound, redirect } from "next/navigation";

import { ApiError, getDraft } from "../../../lib/api";
import type { PlanDraft } from "../../../lib/api";
import { getAccessToken } from "../../../lib/session";

/**
 * Reads the draft for a page.
 *
 * A draft that is not the caller's own is answered by the API with the uniform
 * 404, so the page shows `notFound()` and cannot tell the difference between
 * "another member's draft" and "no such plan".
 *
 * A missing session goes to the sign-in page with a return path, so the user
 * comes back to the draft instead of the start page.
 */
export async function requireDraft(
  planId: string,
  currentPath: string,
): Promise<PlanDraft> {
  const token = await getAccessToken();

  if (token === null) {
    redirect(`/login?next=${encodeURIComponent(currentPath)}`);
  }

  try {
    return await getDraft(token, planId);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      notFound();
    }

    throw error;
  }
}
