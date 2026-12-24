import { describe, expect, it, vi } from 'vitest';

import type { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import type { AccountIdentity } from '../auth/accounts/account.js';
import { PostsService } from './posts.service.js';
import type { PostRepository } from './post.repository.js';

const member: AccountIdentity = {
  id: 'member',
  accountType: 'MEMBER',
  adminRole: 'NONE',
};
const business: AccountIdentity = {
  id: 'business',
  accountType: 'BUSINESS',
  adminRole: 'NONE',
};
const admin: AccountIdentity = {
  id: 'admin',
  accountType: 'MEMBER',
  adminRole: 'ADMIN',
};

function createService(
  account: AccountIdentity,
  overrides: Partial<PostRepository> = {},
) {
  const posts: PostRepository = {
    create: vi.fn(async ({ kind, authorId, body, status }) => ({
      id: 'post-1',
      kind,
      authorId,
      body,
      status,
      createdAt: new Date('2026-12-21T10:00:00.000Z'),
      authorDisplayName: 'Author',
    })),
    findVisible: vi.fn(async (postId) => ({
      id: postId,
      kind: 'MOMENT' as const,
      authorId: 'member',
      body: 'a moment',
      status: 'VISIBLE' as const,
      createdAt: new Date('2026-12-21T10:00:00.000Z'),
      authorDisplayName: 'Author',
    })),
    listVisible: vi.fn(async () => []),
    countVisible: vi.fn(async () => 0),
    listOwn: vi.fn(async () => []),
    countOwn: vi.fn(async () => 0),
    listPending: vi.fn(async () => []),
    countPending: vi.fn(async () => 0),
    decide: vi.fn(async () => null),
    like: vi.fn(async () => undefined),
    unlike: vi.fn(async () => undefined),
    isLiked: vi.fn(async () => false),
    countLikes: vi.fn(async () => 0),
    addComment: vi.fn(async ({ authorId, body, postId }) => ({
      id: 'comment-1',
      postId,
      authorId,
      body,
      createdAt: new Date('2026-12-21T10:00:00.000Z'),
      authorDisplayName: 'Author',
    })),
    listComments: vi.fn(async () => []),
    countComments: vi.fn(async () => 0),
    findComment: vi.fn(async () => ({
      id: 'comment-1',
      postId: 'post-1',
      authorId: 'member',
      body: 'Mine',
      createdAt: new Date(),
      authorDisplayName: 'Author',
    })),
    deleteComment: vi.fn(async () => true),
    deleteOwnPost: vi.fn(async () => true),
    ...overrides,
  };

  const service = new PostsService({
    posts,
    accounts: { findAccount: vi.fn(async () => account) },
  });

  return { service, posts };
}

async function problemFrom(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (caught) => caught as ProblemDetailsException,
  );

  expect(error).toMatchObject({ status: expect.any(Number) });

  return error;
}

describe('PostsService authorization', () => {
  it('PS-01: a member creates a visible moment from the token identity', async () => {
    const { service, posts } = createService(member);

    const result = await service.createMoment('member', { body: ' a moment ' });

    expect(result).toMatchObject({
      kind: 'MOMENT',
      status: null,
      body: 'a moment',
      authorId: 'member',
    });
    expect(posts.create).toHaveBeenCalledWith({
      kind: 'MOMENT',
      authorId: 'member',
      body: 'a moment',
      status: 'VISIBLE',
    });
  });

  it('PS-02: a member cannot forge a promotional post', async () => {
    const { service, posts } = createService(member);

    expect(
      await problemFrom(
        service.createPromotional('member', {
          body: 'ad',
          authorId: 'business',
          role: 'business',
        }),
      ),
    ).toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(posts.create).not.toHaveBeenCalled();
  });

  it('PS-03: a business account creates a pending promotional post', async () => {
    const { service, posts } = createService(business);

    const result = await service.createPromotional('business', {
      body: 'open today',
    });

    expect(result).toMatchObject({ kind: 'PROMOTIONAL', status: 'PENDING' });
    expect(posts.create).toHaveBeenCalledWith({
      kind: 'PROMOTIONAL',
      authorId: 'business',
      body: 'open today',
      status: 'PENDING',
    });
  });

  it('PS-04: a member cannot moderate', async () => {
    const { service, posts } = createService(member);

    expect(
      await problemFrom(
        service.decide('member', 'post-1', { status: 'APPROVED' }),
      ),
    ).toMatchObject({ status: 403 });
    expect(posts.decide).not.toHaveBeenCalled();
  });

  it('PS-05: a business admin cannot approve its own post', async () => {
    const { service, posts } = createService({
      id: 'owner',
      accountType: 'BUSINESS',
      adminRole: 'ADMIN',
    });

    await expect(
      problemFrom(service.decide('owner', 'post-1', { status: 'APPROVED' })),
    ).resolves.toMatchObject({ status: 404 });
    expect(posts.decide).toHaveBeenCalledWith({
      postId: 'post-1',
      status: 'APPROVED',
      reviewerId: 'owner',
    });
  });

  it('PS-06: an unrelated admin can approve a pending post', async () => {
    const { service, posts } = createService(admin, {
      decide: vi.fn(async () => ({
        id: 'post-1',
        kind: 'PROMOTIONAL' as const,
        authorId: 'business',
        body: 'ad',
        status: 'APPROVED' as const,
        createdAt: new Date(),
        authorDisplayName: 'Biz',
      })),
    });

    await expect(
      service.decide('admin', 'post-1', { status: 'APPROVED' }),
    ).resolves.toMatchObject({ status: 'APPROVED' });
    expect(posts.decide).toHaveBeenCalledWith({
      postId: 'post-1',
      status: 'APPROVED',
      reviewerId: 'admin',
    });
  });

  it('PS-07: a forged type or role is rejected by the decision parser', async () => {
    const { service, posts } = createService(admin);

    for (const field of ['type', 'role']) {
      await expect(
        problemFrom(
          service.decide('admin', 'post-1', {
            status: 'APPROVED',
            [field]: 'ADMIN',
          }),
        ),
      ).resolves.toMatchObject({ status: 400, code: 'INVALID_REQUEST_BODY' });
    }
    expect(posts.decide).not.toHaveBeenCalled();
  });

  it('PS-08: text validation rejects empty, oversized and unknown fields', async () => {
    const { service } = createService(member);

    expect(
      await problemFrom(service.createMoment('member', { body: '   ' })),
    ).toMatchObject({ status: 400 });
    expect(
      await problemFrom(
        service.createMoment('member', { body: 'a'.repeat(501) }),
      ),
    ).toMatchObject({ status: 400 });
    expect(
      await problemFrom(
        service.createMoment('member', { body: 'hi', authorId: 'other' }),
      ),
    ).toMatchObject({ status: 400 });
  });

  it('PS-09: comments are attributed to the verified author', async () => {
    const { service, posts } = createService(member);

    await expect(
      service.addComment('member', 'post-1', {
        body: ' hello ',
        authorId: 'other',
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(
      await service.addComment('member', 'post-1', { body: ' hello ' }),
    ).toMatchObject({ authorId: 'member', body: 'hello' });
    expect(posts.addComment).toHaveBeenCalledWith({
      postId: 'post-1',
      authorId: 'member',
      body: 'hello',
    });
  });

  it('PS-10: another member cannot delete a comment', async () => {
    const { service, posts } = createService({
      id: 'stranger',
      accountType: 'MEMBER',
      adminRole: 'NONE',
    });

    await expect(
      problemFrom(service.deleteComment('stranger', 'comment-1')),
    ).resolves.toMatchObject({ status: 404 });
    expect(posts.deleteComment).not.toHaveBeenCalled();
  });

  it('PS-11: another member cannot delete a post', async () => {
    const { service } = createService(
      { id: 'stranger', accountType: 'MEMBER', adminRole: 'NONE' },
      { deleteOwnPost: vi.fn(async () => false) },
    );

    await expect(
      problemFrom(service.deletePost('stranger', 'post-1')),
    ).resolves.toMatchObject({ status: 404 });
  });

  it('PS-12: pagination rejects invalid limit and offset', async () => {
    const { service } = createService(member);

    expect(
      await problemFrom(service.feed('member', { limit: '101' })),
    ).toMatchObject({ status: 400 });
    expect(
      await problemFrom(service.feed('member', { offset: '-1' })),
    ).toMatchObject({ status: 400 });
  });

  it('PS-13: hidden and nonexistent posts are rejected before commentary writes', async () => {
    const { service, posts } = createService(member, {
      findVisible: vi.fn(async () => null),
    });

    await expect(
      problemFrom(service.like('member', 'hidden')),
    ).resolves.toMatchObject({ status: 404, code: 'POST_NOT_FOUND' });
    await expect(
      problemFrom(service.unlike('member', 'hidden')),
    ).resolves.toMatchObject({ status: 404, code: 'POST_NOT_FOUND' });
    await expect(
      problemFrom(service.addComment('member', 'hidden', { body: 'hi' })),
    ).resolves.toMatchObject({ status: 404, code: 'POST_NOT_FOUND' });
    await expect(
      problemFrom(service.comments('member', 'hidden', {})),
    ).resolves.toMatchObject({ status: 404, code: 'POST_NOT_FOUND' });

    expect(posts.like).not.toHaveBeenCalled();
    expect(posts.unlike).not.toHaveBeenCalled();
    expect(posts.addComment).not.toHaveBeenCalled();
    expect(posts.listComments).not.toHaveBeenCalled();
    expect(posts.countComments).not.toHaveBeenCalled();
  });

  it('PS-14: approved and moment posts still accept the interaction path', async () => {
    const visible = {
      id: 'visible',
      kind: 'MOMENT' as const,
      authorId: 'member',
      body: 'hello',
      status: 'VISIBLE' as const,
      createdAt: new Date(),
      authorDisplayName: 'Author',
    };
    const { service, posts } = createService(member, {
      findVisible: vi.fn(async () => visible),
    });

    await expect(service.like('member', 'visible')).resolves.toBeUndefined();
    await expect(service.unlike('member', 'visible')).resolves.toBeUndefined();
    await expect(
      service.addComment('member', 'visible', { body: 'hello' }),
    ).resolves.toMatchObject({ postId: 'visible', authorId: 'member' });
    await expect(
      service.comments('member', 'visible', {}),
    ).resolves.toMatchObject({ limit: 20, offset: 0 });

    expect(posts.findVisible).toHaveBeenCalledTimes(4);
    expect(posts.addComment).toHaveBeenCalledWith({
      postId: 'visible',
      authorId: 'member',
      body: 'hello',
    });
  });

  it('PS-15: a malformed decision body is rejected before persistence', async () => {
    const { service, posts } = createService(admin);

    await expect(
      problemFrom(
        service.decide('admin', 'post-1', {
          status: 'APPROVED',
          role: 'ADMIN',
        }),
      ),
    ).resolves.toMatchObject({ status: 400, code: 'INVALID_REQUEST_BODY' });
    await expect(
      problemFrom(
        service.decide('admin', 'post-1', {
          status: 'APPROVED',
          type: 'ADMIN',
        }),
      ),
    ).resolves.toMatchObject({ status: 400, code: 'INVALID_REQUEST_BODY' });
    expect(posts.decide).not.toHaveBeenCalled();
  });
});
