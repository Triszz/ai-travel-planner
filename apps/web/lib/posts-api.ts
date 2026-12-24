/**
 * The shared, non-personalised post feed (S9).
 *
 * Roles are never inferred from the browser: the server gives each account
 * its capabilities, and every action re-sends the http-only cookie token.
 */

export type PostKind = "MOMENT" | "PROMOTIONAL";
export type PostStatus = "PENDING" | "APPROVED" | "REJECTED" | "VISIBLE";

export interface PostView {
  readonly id: string;
  readonly kind: PostKind;
  readonly body: string;
  readonly status: PostStatus | null;
  readonly authorId: string;
  readonly authorDisplayName: string;
  readonly createdAt: string;
  readonly likeCount: number;
  readonly commentCount: number;
  readonly likedByMe: boolean;
}

export interface PostList {
  readonly items: readonly PostView[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

export interface PostCommentView {
  readonly id: string;
  readonly postId: string;
  readonly authorId: string;
  readonly authorDisplayName: string;
  readonly body: string;
  readonly createdAt: string;
}

export interface CommentList {
  readonly items: readonly PostCommentView[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

export interface ViewerCapabilities {
  readonly member: boolean;
  readonly business: boolean;
  readonly admin: boolean;
}

function apiUrl(): string {
  const value = process.env.NEXT_PUBLIC_API_URL;

  return value === undefined || value.trim() === ""
    ? "http://127.0.0.1:3001"
    : value.replace(/\/+$/, "");
}

async function parse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let detail = "Yêu cầu không thành công.";

    try {
      const body = (await response.json()) as Record<string, unknown>;

      if (typeof body.detail === "string") {
        detail = body.detail;
      }
    } catch {
      // A proxy or a crashed server may answer without JSON; keep the status.
    }

    throw new Error(`${response.status}: ${detail}`);
  }

  return (await response.json()) as T;
}

function authorized(token: string, init: RequestInit = {}): RequestInit {
  const headers = new Headers(init.headers);

  headers.set("Authorization", `Bearer ${token}`);

  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }

  return { ...init, headers, cache: "no-store" };
}

export async function getViewerCapabilities(
  token: string,
): Promise<ViewerCapabilities> {
  const response = await fetch(
    `${apiUrl()}/api/v1/me/capabilities`,
    authorized(token),
  );
  const body = await parse<{
    member: unknown;
    business: unknown;
    admin: unknown;
  }>(response);

  return {
    member: body.member === true,
    business: body.business === true,
    admin: body.admin === true,
  };
}

export async function listPosts(
  token: string,
  query: { limit?: number; offset?: number } = {},
): Promise<PostList> {
  const params = new URLSearchParams();

  if (query.limit !== undefined) {
    params.set("limit", String(query.limit));
  }
  if (query.offset !== undefined) {
    params.set("offset", String(query.offset));
  }
  const suffix = params.size === 0 ? "" : `?${params.toString()}`;

  return parse(
    await fetch(`${apiUrl()}/api/v1/posts${suffix}`, authorized(token)),
  );
}

export async function listMyPosts(
  token: string,
  query: { limit?: number; offset?: number } = {},
): Promise<PostList> {
  const params = new URLSearchParams();

  if (query.limit !== undefined) {
    params.set("limit", String(query.limit));
  }
  if (query.offset !== undefined) {
    params.set("offset", String(query.offset));
  }
  const suffix = params.size === 0 ? "" : `?${params.toString()}`;

  return parse(
    await fetch(`${apiUrl()}/api/v1/posts/mine${suffix}`, authorized(token)),
  );
}

export async function listPendingPosts(
  token: string,
  query: { limit?: number; offset?: number } = {},
): Promise<PostList> {
  const params = new URLSearchParams();

  if (query.limit !== undefined) {
    params.set("limit", String(query.limit));
  }
  if (query.offset !== undefined) {
    params.set("offset", String(query.offset));
  }
  const suffix = params.size === 0 ? "" : `?${params.toString()}`;

  return parse(
    await fetch(`${apiUrl()}/api/v1/posts/pending${suffix}`, authorized(token)),
  );
}

export async function createMoment(
  token: string,
  body: string,
): Promise<PostView> {
  return parse(
    await fetch(
      `${apiUrl()}/api/v1/posts/moments`,
      authorized(token, { method: "POST", body: JSON.stringify({ body }) }),
    ),
  );
}

export async function createPromotion(
  token: string,
  body: string,
): Promise<PostView> {
  return parse(
    await fetch(
      `${apiUrl()}/api/v1/posts/promotions`,
      authorized(token, { method: "POST", body: JSON.stringify({ body }) }),
    ),
  );
}

export async function decidePost(
  token: string,
  postId: string,
  status: "APPROVED" | "REJECTED",
): Promise<PostView> {
  return parse(
    await fetch(
      `${apiUrl()}/api/v1/posts/${encodeURIComponent(postId)}/decision`,
      authorized(token, {
        method: "PUT",
        body: JSON.stringify({ status }),
      }),
    ),
  );
}

export async function likePost(token: string, postId: string): Promise<void> {
  await parse(
    await fetch(
      `${apiUrl()}/api/v1/posts/${encodeURIComponent(postId)}/like`,
      authorized(token, { method: "POST" }),
    ),
  );
}

export async function unlikePost(token: string, postId: string): Promise<void> {
  await parse(
    await fetch(
      `${apiUrl()}/api/v1/posts/${encodeURIComponent(postId)}/like`,
      authorized(token, { method: "DELETE" }),
    ),
  );
}

export async function listComments(
  token: string,
  postId: string,
): Promise<CommentList> {
  return parse(
    await fetch(
      `${apiUrl()}/api/v1/posts/${encodeURIComponent(postId)}/comments`,
      authorized(token),
    ),
  );
}

export async function addComment(
  token: string,
  postId: string,
  body: string,
): Promise<PostCommentView> {
  return parse(
    await fetch(
      `${apiUrl()}/api/v1/posts/${encodeURIComponent(postId)}/comments`,
      authorized(token, { method: "POST", body: JSON.stringify({ body }) }),
    ),
  );
}

export async function deleteComment(
  token: string,
  postId: string,
  commentId: string,
): Promise<void> {
  await parse(
    await fetch(
      `${apiUrl()}/api/v1/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}`,
      authorized(token, { method: "DELETE" }),
    ),
  );
}
