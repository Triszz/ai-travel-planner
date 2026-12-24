import type { PrismaClientSource } from '../places/repositories/prisma-client.js';
import type { PostKind, PostStatus } from '../generated/prisma/enums.js';
import type { CommentView, PostView } from './domain/post.js';
import type {
  PostRepository,
  StoredComment,
  StoredPost,
} from './post.repository.js';

/**
 * PostgreSQL implementation of the shared post feed.
 *
 * Every feed query names the visibility rule in `where`, rather than fetching
 * and filtering later: an unapproved promotion cannot leak through a read
 * path that forgot a UI check. Counts use the same predicate as the list, so
 * pagination totals cannot disagree with the items.
 */
export class PrismaPostRepository implements PostRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async create(input: {
    kind: PostKind;
    authorId: string;
    body: string;
    status: PostStatus;
  }): Promise<StoredPost> {
    const row = await this.clientSource().post.create({
      data: {
        kind: input.kind,
        authorId: input.authorId,
        body: input.body,
        status: input.status,
      },
      include: { author: { select: { displayName: true } } },
    });

    return toStoredPost(row);
  }

  async findVisible(postId: string): Promise<StoredPost | null> {
    const row = await this.clientSource().post.findFirst({
      where: {
        id: postId,
        OR: [
          { kind: 'MOMENT', status: 'VISIBLE' },
          { kind: 'PROMOTIONAL', status: 'APPROVED' },
        ],
      },
      include: { author: { select: { displayName: true } } },
    });

    return row ? toStoredPost(row) : null;
  }

  async listVisible(args: {
    limit: number;
    offset: number;
    viewerId: string;
  }): Promise<PostView[]> {
    const rows = await this.clientSource().post.findMany({
      where: {
        OR: [
          { kind: 'MOMENT', status: 'VISIBLE' },
          { kind: 'PROMOTIONAL', status: 'APPROVED' },
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: args.limit,
      skip: args.offset,
      include: {
        author: { select: { displayName: true } },
        _count: { select: { likes: true, comments: true } },
      },
    });

    const liked = await this.likedPostIds(
      args.viewerId,
      rows.map((row) => row.id),
    );

    return rows.map((row) =>
      toPostView(row, liked.has(row.id), row._count.likes, row._count.comments),
    );
  }

  async countVisible(): Promise<number> {
    return this.clientSource().post.count({ where: visibleWhere });
  }

  async listOwn(args: {
    authorId: string;
    limit: number;
    offset: number;
  }): Promise<PostView[]> {
    const rows = await this.clientSource().post.findMany({
      where: { authorId: args.authorId },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: args.limit,
      skip: args.offset,
      include: {
        author: { select: { displayName: true } },
        _count: { select: { likes: true, comments: true } },
      },
    });

    const liked = await this.likedPostIds(
      args.authorId,
      rows.map((row) => row.id),
    );

    return rows.map((row) =>
      toPostView(row, liked.has(row.id), row._count.likes, row._count.comments),
    );
  }

  async countOwn(authorId: string): Promise<number> {
    return this.clientSource().post.count({ where: { authorId } });
  }

  async listPending(args: {
    limit: number;
    offset: number;
  }): Promise<PostView[]> {
    const rows = await this.clientSource().post.findMany({
      where: { kind: 'PROMOTIONAL', status: 'PENDING' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: args.limit,
      skip: args.offset,
      include: {
        author: { select: { displayName: true } },
        _count: { select: { likes: true, comments: true } },
      },
    });

    return rows.map((row) =>
      toPostView(row, false, row._count.likes, row._count.comments),
    );
  }

  async countPending(): Promise<number> {
    return this.clientSource().post.count({
      where: { kind: 'PROMOTIONAL', status: 'PENDING' },
    });
  }

  async decide(args: {
    postId: string;
    status: 'APPROVED' | 'REJECTED';
    reviewerId: string;
  }): Promise<StoredPost | null> {
    // Conditional update: only a pending promotional post can change state.
    // Two admins deciding at once leave exactly one winner.
    const updated = await this.clientSource().post.updateMany({
      where: {
        id: args.postId,
        kind: 'PROMOTIONAL',
        status: 'PENDING',
        authorId: { not: args.reviewerId },
      },
      data: {
        status: args.status,
        reviewerId: args.reviewerId,
        reviewedAt: new Date(),
      },
    });

    if (updated.count === 0) {
      return null;
    }

    const row = await this.clientSource().post.findUnique({
      where: { id: args.postId },
      include: { author: { select: { displayName: true } } },
    });

    return row ? toStoredPost(row) : null;
  }

  async like(args: { postId: string; userId: string }): Promise<void> {
    // The composite primary key is the last line of defence against a
    // concurrent duplicate request, even if two processes race here.
    await this.clientSource().postLike.upsert({
      where: {
        userId_postId: { userId: args.userId, postId: args.postId },
      },
      create: { userId: args.userId, postId: args.postId },
      update: {},
    });
  }

  async unlike(args: { postId: string; userId: string }): Promise<void> {
    await this.clientSource().postLike.deleteMany({
      where: { userId: args.userId, postId: args.postId },
    });
  }

  async isLiked(args: { postId: string; userId: string }): Promise<boolean> {
    return (
      (await this.clientSource().postLike.count({
        where: { userId: args.userId, postId: args.postId },
      })) > 0
    );
  }

  async countLikes(postId: string): Promise<number> {
    return this.clientSource().postLike.count({ where: { postId } });
  }

  async addComment(args: {
    postId: string;
    authorId: string;
    body: string;
  }): Promise<StoredComment> {
    const row = await this.clientSource().postComment.create({
      data: {
        postId: args.postId,
        authorId: args.authorId,
        body: args.body,
      },
      include: { author: { select: { displayName: true } } },
    });

    return toStoredComment(row);
  }

  async listComments(args: {
    postId: string;
    limit: number;
    offset: number;
  }): Promise<CommentView[]> {
    const rows = await this.clientSource().postComment.findMany({
      where: { postId: args.postId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: args.limit,
      skip: args.offset,
      include: { author: { select: { displayName: true } } },
    });

    return rows.map(toCommentView);
  }

  async countComments(postId: string): Promise<number> {
    return this.clientSource().postComment.count({ where: { postId } });
  }

  async findComment(commentId: string): Promise<StoredComment | null> {
    const row = await this.clientSource().postComment.findUnique({
      where: { id: commentId },
      include: { author: { select: { displayName: true } } },
    });

    return row ? toStoredComment(row) : null;
  }

  async deleteComment(commentId: string, authorId: string): Promise<boolean> {
    const deleted = await this.clientSource().postComment.deleteMany({
      where: { id: commentId, authorId },
    });

    return deleted.count > 0;
  }

  async deleteOwnPost(postId: string, authorId: string): Promise<boolean> {
    const deleted = await this.clientSource().post.deleteMany({
      where: { id: postId, authorId },
    });

    return deleted.count > 0;
  }

  private async likedPostIds(
    viewerId: string,
    postIds: string[],
  ): Promise<Set<string>> {
    if (postIds.length === 0) {
      return new Set();
    }

    const rows = await this.clientSource().postLike.findMany({
      where: { userId: viewerId, postId: { in: postIds } },
      select: { postId: true },
    });

    return new Set(rows.map((row) => row.postId));
  }
}

const visibleWhere = {
  OR: [
    { kind: 'MOMENT' as const, status: 'VISIBLE' as const },
    { kind: 'PROMOTIONAL' as const, status: 'APPROVED' as const },
  ],
};

type PostRow = {
  id: string;
  kind: PostKind;
  authorId: string;
  body: string;
  status: PostStatus;
  createdAt: Date;
  author: { displayName: string };
};

function toStoredPost(row: PostRow): StoredPost {
  return {
    id: row.id,
    kind: row.kind,
    authorId: row.authorId,
    body: row.body,
    status: row.status,
    createdAt: row.createdAt,
    authorDisplayName: row.author.displayName,
  };
}

function toPostView(
  row: PostRow,
  likedByMe: boolean,
  likeCount: number,
  commentCount: number,
): PostView {
  return {
    id: row.id,
    kind: row.kind,
    body: row.body,
    // A pending or rejected promotion is never returned by a public read;
    // only the author's own list carries a status, so they can see why it is
    // absent from the shared feed.
    status: row.kind === 'PROMOTIONAL' ? row.status : null,
    authorId: row.authorId,
    authorDisplayName: row.author.displayName,
    createdAt: row.createdAt.toISOString(),
    likeCount,
    commentCount,
    likedByMe,
  };
}

type CommentRow = {
  id: string;
  postId: string;
  authorId: string;
  body: string;
  createdAt: Date;
  author: { displayName: string };
};

function toStoredComment(row: CommentRow): StoredComment {
  return {
    id: row.id,
    postId: row.postId,
    authorId: row.authorId,
    body: row.body,
    createdAt: row.createdAt,
    authorDisplayName: row.author.displayName,
  };
}

function toCommentView(row: CommentRow): CommentView {
  return {
    ...toStoredComment(row),
    createdAt: row.createdAt.toISOString(),
  };
}
