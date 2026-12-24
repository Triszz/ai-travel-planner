import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import type { AccountIdentity } from '../auth/accounts/account.js';
import type { PostKind, PostStatus } from '../generated/prisma/enums.js';
import type { CommentView, PostList, PostView } from './domain/post.js';
import type { PostRepository } from './post.repository.js';

function problem(
  status: number,
  type: string,
  code: string,
  title: string,
  detail: string,
): ProblemDetailsException {
  return new ProblemDetailsException({ status, type, code, title, detail });
}

function notAuthenticated(): ProblemDetailsException {
  return problem(
    401,
    'invalid-token',
    'INVALID_TOKEN',
    'Unauthorized',
    'The signed-in account could not be found.',
  );
}

function forbidden(detail: string): ProblemDetailsException {
  return problem(403, 'forbidden', 'FORBIDDEN', 'Forbidden', detail);
}

function notFound(): ProblemDetailsException {
  return problem(
    404,
    'post-not-found',
    'POST_NOT_FOUND',
    'Not Found',
    'The requested post was not found.',
  );
}

function commentNotFound(): ProblemDetailsException {
  return problem(
    404,
    'comment-not-found',
    'COMMENT_NOT_FOUND',
    'Not Found',
    'The requested comment was not found.',
  );
}

function invalidBody(detail: string, field: string): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 400,
    type: 'invalid-request-body',
    code: 'INVALID_REQUEST_BODY',
    title: 'Bad Request',
    detail,
    extensions: { field },
  });
}

export interface PostsDependencies {
  readonly posts: PostRepository;
  readonly accounts: {
    findAccount(userId: string): Promise<AccountIdentity | null>;
  };
}

/**
 * Application rules for the shared feed.
 *
 * The caller's identity is always the verified JWT user id; their account
 * type and admin role are read from the database on every request. A body
 * field can never become an author id, a post kind or an approval decision.
 */
export class PostsService {
  constructor(private readonly dependencies: PostsDependencies) {}

  private async account(userId: string): Promise<AccountIdentity> {
    const found = await this.dependencies.accounts.findAccount(userId);

    if (!found) {
      throw notAuthenticated();
    }

    return found;
  }

  private page(query: unknown): { limit: number; offset: number } {
    const record =
      typeof query === 'object' && query !== null && !Array.isArray(query)
        ? (query as Record<string, unknown>)
        : {};

    const limit = record.limit === undefined ? 20 : Number(record.limit);
    const offset = record.offset === undefined ? 0 : Number(record.offset);

    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw invalidBody('limit must be an integer from 1 to 100.', 'limit');
    }

    if (!Number.isInteger(offset) || offset < 0) {
      throw invalidBody('offset must be a non-negative integer.', 'offset');
    }

    return { limit, offset };
  }

  private text(value: unknown, field: string, max: number): string {
    if (typeof value !== 'string') {
      throw invalidBody(`"${field}" must be a string.`, field);
    }

    const trimmed = value.trim();

    if (trimmed.length === 0 || trimmed.length > max) {
      throw invalidBody(
        `"${field}" must be between 1 and ${max} characters.`,
        field,
      );
    }

    return trimmed;
  }

  private bodyOf(value: unknown): Record<string, unknown> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw invalidBody('The request body must be a JSON object.', 'body');
    }

    return value as Record<string, unknown>;
  }

  private postId(value: unknown): string {
    if (
      typeof value !== 'string' ||
      value.trim().length === 0 ||
      value.length > 64
    ) {
      throw invalidBody('postId must be a non-empty string.', 'postId');
    }

    return value.trim();
  }

  async createMoment(userId: string, body: unknown): Promise<PostView> {
    await this.account(userId);
    const fields = this.bodyOf(body);

    for (const key of Object.keys(fields)) {
      if (key !== 'body') {
        throw invalidBody(`Unknown field ${JSON.stringify(key)}.`, key);
      }
    }

    const text = this.text(fields.body, 'body', 500);
    const row = await this.dependencies.posts.create({
      kind: 'MOMENT',
      authorId: userId,
      body: text,
      status: 'VISIBLE',
    });

    return this.view(row, false, 0, 0);
  }

  async createPromotional(userId: string, body: unknown): Promise<PostView> {
    const account = await this.account(userId);

    if (account.accountType !== 'BUSINESS') {
      throw forbidden('Only a business account may create a promotional post.');
    }

    const fields = this.bodyOf(body);

    for (const key of Object.keys(fields)) {
      if (key !== 'body') {
        throw invalidBody(`Unknown field ${JSON.stringify(key)}.`, key);
      }
    }

    const text = this.text(fields.body, 'body', 500);
    const row = await this.dependencies.posts.create({
      kind: 'PROMOTIONAL',
      authorId: userId,
      body: text,
      status: 'PENDING',
    });

    return this.view(row, false, 0, 0);
  }

  async capabilities(
    userId: string,
  ): Promise<{ member: boolean; business: boolean; admin: boolean }> {
    const account = await this.account(userId);

    return {
      member: account.accountType === 'MEMBER' || account.adminRole === 'ADMIN',
      business: account.accountType === 'BUSINESS',
      admin: account.adminRole === 'ADMIN',
    };
  }

  async feed(userId: string, query: unknown): Promise<PostList> {
    await this.account(userId);
    const page = this.page(query);
    const items = await this.dependencies.posts.listVisible({
      ...page,
      viewerId: userId,
    });

    return {
      items,
      total: await this.dependencies.posts.countVisible(),
      ...page,
    };
  }

  async mine(userId: string, query: unknown): Promise<PostList> {
    await this.account(userId);
    const page = this.page(query);
    const items = await this.dependencies.posts.listOwn({
      ...page,
      authorId: userId,
    });

    return {
      items,
      total: await this.dependencies.posts.countOwn(userId),
      ...page,
    };
  }

  async detail(userId: string, postId: string): Promise<PostView> {
    await this.account(userId);
    const id = this.postId(postId);
    const row = await this.dependencies.posts.findVisible(id);

    if (!row) {
      throw notFound();
    }

    const commentCount = await this.dependencies.posts.countComments(id);

    return this.view(
      row,
      await this.dependencies.posts.isLiked({ postId: id, userId }),
      await this.dependencies.posts.countLikes(id),
      commentCount,
    );
  }

  async pending(userId: string, query: unknown): Promise<PostList> {
    const account = await this.account(userId);

    if (account.adminRole !== 'ADMIN') {
      throw forbidden('Only an admin may inspect pending promotional posts.');
    }

    const page = this.page(query);
    const items = await this.dependencies.posts.listPending(page);

    return {
      items,
      total: await this.dependencies.posts.countPending(),
      ...page,
    };
  }

  async decide(
    userId: string,
    postId: string,
    body: unknown,
  ): Promise<PostView> {
    const account = await this.account(userId);

    if (account.adminRole !== 'ADMIN') {
      throw forbidden('Only an admin may moderate promotional posts.');
    }

    const fields = this.bodyOf(body);

    for (const key of Object.keys(fields)) {
      if (key !== 'status') {
        throw invalidBody(`Unknown field ${JSON.stringify(key)}.`, key);
      }
    }

    // The status comes only from the validated request body. Unexpected
    // authorization-like fields are rejected instead of being ignored.
    const status = fields.status;

    if (status !== 'APPROVED' && status !== 'REJECTED') {
      throw invalidBody('status must be APPROVED or REJECTED.', 'status');
    }

    const id = this.postId(postId);
    const row = await this.dependencies.posts.decide({
      postId: id,
      status,
      reviewerId: userId,
    });

    if (!row) {
      throw notFound();
    }

    return this.view(
      row,
      false,
      0,
      await this.dependencies.posts.countComments(id),
    );
  }

  async requireVisiblePost(postId: string): Promise<string> {
    const id = this.postId(postId);

    if (!(await this.dependencies.posts.findVisible(id))) {
      throw notFound();
    }

    return id;
  }

  async like(userId: string, postId: string): Promise<void> {
    await this.account(userId);
    const id = await this.requireVisiblePost(postId);

    await this.dependencies.posts.like({ postId: id, userId });
  }

  async unlike(userId: string, postId: string): Promise<void> {
    await this.account(userId);
    const id = await this.requireVisiblePost(postId);

    await this.dependencies.posts.unlike({ postId: id, userId });
  }

  async addComment(
    userId: string,
    postId: string,
    body: unknown,
  ): Promise<CommentView> {
    await this.account(userId);
    const id = await this.requireVisiblePost(postId);
    const fields = this.bodyOf(body);

    for (const key of Object.keys(fields)) {
      if (key !== 'body') {
        throw invalidBody(`Unknown field ${JSON.stringify(key)}.`, key);
      }
    }

    const text = this.text(fields.body, 'body', 300);
    const row = await this.dependencies.posts.addComment({
      postId: id,
      authorId: userId,
      body: text,
    });

    return {
      ...row,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async comments(
    userId: string,
    postId: string,
    query: unknown,
  ): Promise<{
    items: CommentView[];
    total: number;
    limit: number;
    offset: number;
  }> {
    await this.account(userId);
    const id = await this.requireVisiblePost(postId);
    const page = this.page(query);

    return {
      items: await this.dependencies.posts.listComments({
        postId: id,
        ...page,
      }),
      total: await this.dependencies.posts.countComments(id),
      ...page,
    };
  }

  async deleteComment(userId: string, commentId: string): Promise<void> {
    await this.account(userId);
    const comment = await this.dependencies.posts.findComment(commentId);

    if (!comment) {
      throw commentNotFound();
    }

    if (comment.authorId !== userId) {
      // The same 404 is used for "not yours" and "does not exist", so guessing
      // a comment id cannot reveal another member's text.
      throw commentNotFound();
    }

    await this.dependencies.posts.deleteComment(commentId, userId);
  }

  async deletePost(userId: string, postId: string): Promise<void> {
    await this.account(userId);
    const id = this.postId(postId);

    if (!(await this.dependencies.posts.deleteOwnPost(id, userId))) {
      throw notFound();
    }
  }

  private view(
    row: {
      id: string;
      kind: PostKind;
      authorId: string;
      body: string;
      status: PostStatus;
      createdAt: Date;
      authorDisplayName: string;
    },
    likedByMe: boolean,
    likeCount: number,
    commentCount: number,
  ): PostView {
    return {
      id: row.id,
      kind: row.kind,
      body: row.body,
      status: row.kind === 'PROMOTIONAL' ? row.status : null,
      authorId: row.authorId,
      authorDisplayName: row.authorDisplayName,
      createdAt: row.createdAt.toISOString(),
      likeCount,
      commentCount,
      likedByMe,
    };
  }
}

// Kept as an explicit exported value so tests can assert the rule without
// reaching into a private method.
export const VISIBLE_POST_FILTER = 'MOMENT:VISIBLE,PROMOTIONAL:APPROVED';
