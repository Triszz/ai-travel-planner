import { randomUUID } from 'node:crypto';

import type { PostKind, PostStatus } from '../generated/prisma/enums.js';
import type { CommentView, PostView } from './domain/post.js';
import type {
  PostRepository,
  StoredComment,
  StoredPost,
} from './post.repository.js';

/** In-memory store for HTTP tests: no database and no global shared state. */
export class InMemoryPostRepository implements PostRepository {
  private readonly posts: {
    id: string;
    kind: PostKind;
    authorId: string;
    body: string;
    status: PostStatus;
    createdAt: Date;
    authorDisplayName: string;
    likes: Set<string>;
    comments: StoredComment[];
  }[] = [];

  private likes = 0;

  async create(input: {
    kind: PostKind;
    authorId: string;
    body: string;
    status: PostStatus;
  }): Promise<StoredPost> {
    const row = {
      ...input,
      id: randomUUID(),
      createdAt: new Date(),
      authorDisplayName: input.authorId,
      likes: new Set<string>(),
      comments: [],
    };
    this.posts.push(row);

    return this.view(row);
  }

  private view(row: (typeof this.posts)[number]): StoredPost {
    const { likes: _likes, comments: _comments, ...stored } = row;

    return stored;
  }

  async findVisible(postId: string): Promise<StoredPost | null> {
    const row = this.posts.find(
      (entry) =>
        entry.id === postId &&
        ((entry.kind === 'MOMENT' && entry.status === 'VISIBLE') ||
          (entry.kind === 'PROMOTIONAL' && entry.status === 'APPROVED')),
    );

    return row ? this.view(row) : null;
  }

  private visibleRows(): (typeof this.posts)[number][] {
    return this.posts
      .filter(
        (entry) =>
          (entry.kind === 'MOMENT' && entry.status === 'VISIBLE') ||
          (entry.kind === 'PROMOTIONAL' && entry.status === 'APPROVED'),
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async listVisible(args: {
    limit: number;
    offset: number;
    viewerId: string;
  }): Promise<PostView[]> {
    return this.visibleRows()
      .slice(args.offset, args.offset + args.limit)
      .map((row) => this.postView(row, args.viewerId));
  }

  async countVisible(): Promise<number> {
    return this.visibleRows().length;
  }

  async listOwn(args: {
    authorId: string;
    limit: number;
    offset: number;
  }): Promise<PostView[]> {
    return this.posts
      .filter((row) => row.authorId === args.authorId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(args.offset, args.offset + args.limit)
      .map((row) => this.postView(row, args.authorId));
  }

  async countOwn(authorId: string): Promise<number> {
    return this.posts.filter((row) => row.authorId === authorId).length;
  }

  async listPending(args: {
    limit: number;
    offset: number;
  }): Promise<PostView[]> {
    return this.posts
      .filter((row) => row.kind === 'PROMOTIONAL' && row.status === 'PENDING')
      .slice(args.offset, args.offset + args.limit)
      .map((row) => this.postView(row, 'viewer'));
  }

  async countPending(): Promise<number> {
    return this.posts.filter(
      (row) => row.kind === 'PROMOTIONAL' && row.status === 'PENDING',
    ).length;
  }

  async decide(args: {
    postId: string;
    status: 'APPROVED' | 'REJECTED';
    reviewerId: string;
  }): Promise<StoredPost | null> {
    const row = this.posts.find(
      (entry) =>
        entry.id === args.postId &&
        entry.kind === 'PROMOTIONAL' &&
        entry.status === 'PENDING' &&
        entry.authorId !== args.reviewerId,
    );

    if (!row) {
      return null;
    }

    row.status = args.status;

    return this.view(row);
  }

  async like(args: { postId: string; userId: string }): Promise<void> {
    const row = this.posts.find((entry) => entry.id === args.postId);

    if (row) {
      row.likes.add(args.userId);
      this.likes += 1;
    }
  }

  async unlike(args: { postId: string; userId: string }): Promise<void> {
    const row = this.posts.find((entry) => entry.id === args.postId);

    if (row?.likes.delete(args.userId)) {
      this.likes -= 1;
    }
  }

  async isLiked(args: { postId: string; userId: string }): Promise<boolean> {
    return (
      this.posts
        .find((entry) => entry.id === args.postId)
        ?.likes.has(args.userId) ?? false
    );
  }

  async countLikes(postId: string): Promise<number> {
    return this.posts.find((entry) => entry.id === postId)?.likes.size ?? 0;
  }

  async addComment(args: {
    postId: string;
    authorId: string;
    body: string;
  }): Promise<StoredComment> {
    const row: StoredComment = {
      id: randomUUID(),
      postId: args.postId,
      authorId: args.authorId,
      body: args.body,
      createdAt: new Date(),
      authorDisplayName: args.authorId,
    };
    this.posts.find((entry) => entry.id === args.postId)?.comments.push(row);

    return row;
  }

  async listComments(args: {
    postId: string;
    limit: number;
    offset: number;
  }): Promise<CommentView[]> {
    const comments =
      this.posts.find((entry) => entry.id === args.postId)?.comments ?? [];

    return comments
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .slice(args.offset, args.offset + args.limit)
      .map((comment) => ({
        ...comment,
        createdAt: comment.createdAt.toISOString(),
      }));
  }

  async countComments(postId: string): Promise<number> {
    return (
      this.posts.find((entry) => entry.id === postId)?.comments.length ?? 0
    );
  }

  async findComment(commentId: string): Promise<StoredComment | null> {
    for (const post of this.posts) {
      const comment = post.comments.find((entry) => entry.id === commentId);

      if (comment) {
        return comment;
      }
    }

    return null;
  }

  async deleteComment(commentId: string, authorId: string): Promise<boolean> {
    for (const post of this.posts) {
      const index = post.comments.findIndex(
        (entry) => entry.id === commentId && entry.authorId === authorId,
      );

      if (index >= 0) {
        post.comments.splice(index, 1);

        return true;
      }
    }

    return false;
  }

  async deleteOwnPost(postId: string, authorId: string): Promise<boolean> {
    const index = this.posts.findIndex(
      (entry) => entry.id === postId && entry.authorId === authorId,
    );

    if (index < 0) {
      return false;
    }

    this.posts.splice(index, 1);

    return true;
  }

  private postView(
    row: (typeof this.posts)[number],
    viewerId: string,
  ): PostView {
    return {
      ...this.view(row),
      status: row.kind === 'PROMOTIONAL' ? row.status : null,
      createdAt: row.createdAt.toISOString(),
      likeCount: row.likes.size,
      commentCount: row.comments.length,
      likedByMe: row.likes.has(viewerId),
    };
  }

  /** Test-only witness for duplicate-like assertions. */
  get likeCount(): number {
    return this.likes;
  }
}
