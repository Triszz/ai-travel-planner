import type { PostKind, PostStatus } from '../../generated/prisma/enums.js';

/** A post as shown in a member's feed or an author's own list. */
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

export interface CommentView {
  readonly id: string;
  readonly postId: string;
  readonly authorId: string;
  readonly authorDisplayName: string;
  readonly body: string;
  readonly createdAt: string;
}

export interface CommentList {
  readonly items: readonly CommentView[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

export interface LikeResult {
  readonly postId: string;
  readonly liked: boolean;
}

export const POST_BODY_MAX_LENGTH = 500;
export const COMMENT_BODY_MAX_LENGTH = 300;
export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 100;
