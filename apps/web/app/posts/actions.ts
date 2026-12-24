"use server";

import { redirect } from "next/navigation";

import {
  addComment,
  createMoment,
  createPromotion,
  decidePost,
  likePost,
  unlikePost,
} from "../../lib/posts-api";
import { getAccessToken } from "../../lib/session";

/**
 * Post mutations run as server actions.
 *
 * Every action re-reads the http-only cookie and sends no author id, role or
 * account type: the API resolves all three from the signed token. Form errors
 * are returned as encoded query flags so the page can show an explicit state
 * without exposing the raw problem detail.
 */

async function tokenOrRedirect(next: string): Promise<string> {
  const token = await getAccessToken();

  if (token === null) {
    redirect(`/login?next=${encodeURIComponent(next)}`);
  }

  return token;
}

async function runMutation(
  success: string,
  action: (token: string) => Promise<void>,
): Promise<void> {
  const token = await tokenOrRedirect("/posts");
  let failed = false;

  try {
    await action(token);
  } catch {
    failed = true;
  }

  // `redirect` itself throws a control-flow error, so it must stay outside
  // the try/catch above or every success would be rewritten as a failure.
  redirect(failed ? "/posts?error=1" : `/posts?${success}=1`);
}

export async function createMomentAction(formData: FormData): Promise<void> {
  const body = String(formData.get("body") ?? "").trim();

  if (body === "" || body.length > 500) {
    redirect("/posts?error=1&invalid=body");
  }

  await runMutation("created", async (token) => {
    await createMoment(token, body);
  });
}

export async function createPromotionAction(formData: FormData): Promise<void> {
  const body = String(formData.get("body") ?? "").trim();

  if (body === "" || body.length > 500) {
    redirect("/posts?error=1&invalid=body");
  }

  await runMutation("submitted", async (token) => {
    await createPromotion(token, body);
  });
}

export async function likeAction(formData: FormData): Promise<void> {
  const postId = String(formData.get("postId") ?? "");
  const liked = formData.get("liked") === "true";

  if (postId === "") {
    redirect("/posts?error=1&invalid=postId");
  }

  await runMutation("updated", async (token) => {
    if (liked) {
      await unlikePost(token, postId);
    } else {
      await likePost(token, postId);
    }
  });
}

export async function commentAction(formData: FormData): Promise<void> {
  const postId = String(formData.get("postId") ?? "");
  const body = String(formData.get("body") ?? "").trim();

  if (postId === "" || body === "" || body.length > 300) {
    redirect("/posts?error=1&invalid=comment");
  }

  await runMutation("commented", async (token) => {
    await addComment(token, postId, body);
  });
}

export async function decideAction(formData: FormData): Promise<void> {
  const postId = String(formData.get("postId") ?? "");
  const status = String(formData.get("status") ?? "");

  if (postId === "" || (status !== "APPROVED" && status !== "REJECTED")) {
    redirect("/posts?error=1&invalid=decision");
  }

  await runMutation("decided", async (token) => {
    await decidePost(token, postId, status);
  });
}
