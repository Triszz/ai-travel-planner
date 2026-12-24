export const POST_REPOSITORY = Symbol('POST_REPOSITORY');

import type { PostKind, PostStatus } from '../generated/prisma/enums.js';
import type { CommentView, PostView } from './domain/post.js';

/** Stored row shaped only from columns the post API is allowed to expose. */
export interface StoredPost {
  readonly id: string;
  readonly kind: PostKind;
  readonly authorId: string;
  readonly body: string;
  readonly status: PostStatus;
  readonly createdAt: Date;
  readonly authorDisplayName: string;
}

export interface StoredComment {
  readonly id: string;
  readonly postId: string;
  readonly authorId: string;
  readonly body: string;
  readonly createdAt: Date;
  readonly authorDisplayName: string;
}

/**
 * Persistence for posts and their social rows.
 *
 * Every read method takes the caller's id so `likedByMe` can be computed
 * without exposing who else liked a post. There is deliberately no method
 * that lists likes by user. A method that accepts the caller never accepts an
 * author or owner id from the request.
 */
export interface PostRepository {
  create(input: {
    readonly kind: PostKind;
    readonly authorId: string;
    readonly body: string;
    readonly status: PostStatus;
  }): Promise<StoredPost>;

  /** Only posts matching the public visibility filter; never a hidden row. */
  findVisible(postId: string): Promise<StoredPost | null>;

  /** Feed: moment posts plus approved promotions, shared by everyone. */
  listVisible(args: {
    readonly limit: number;
    readonly offset: number;
    readonly viewerId: string;
  }): Promise<PostView[]>;

  countVisible(): Promise<number>;

  /** Author's own posts, including pending and rejected promotions. */
  listOwn(args: {
    readonly authorId: string;
    readonly limit: number;
    readonly offset: number;
  }): Promise<PostView[]>;

  countOwn(authorId: string): Promise<number>;

  /** Admin's moderation queue: pending promotions only. */
  listPending(args: {
    readonly limit: number;
    readonly offset: number;
  }): Promise<PostView[]>;

  countPending(): Promise<number>;

  /** Atomic state change; refuses to change a row already decided on. */
  decide(args: {
    readonly postId: string;
    readonly status: 'APPROVED' | 'REJECTED';
    readonly reviewerId: string;
  }): Promise<StoredPost | null>;

  like(args: {
    readonly postId: string;
    readonly userId: string;
  }): Promise<void>;

  unlike(args: {
    readonly postId: string;
    readonly userId: string;
  }): Promise<void>;

  isLiked(args: {
    readonly postId: string;
    readonly userId: string;
  }): Promise<boolean>;

  countLikes(postId: string): Promise<number>;

  addComment(args: {
    readonly postId: string;
    readonly authorId: string;
    readonly body: string;
  }): Promise<StoredComment>;

  listComments(args: {
    readonly postId: string;
    readonly limit: number;
    readonly offset: number;
  }): Promise<CommentView[]>;

  countComments(postId: string): Promise<number>;

  findComment(commentId: string): Promise<StoredComment | null>;

  deleteComment(commentId: string, authorId: string): Promise<boolean>;

  deleteOwnPost(postId: string, authorId: string): Promise<boolean>;
}
