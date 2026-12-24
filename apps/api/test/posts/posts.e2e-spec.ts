import { randomUUID } from 'node:crypto';

import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ACCOUNT_PROVISIONING_SECRET_ENV } from '../../src/auth/accounts/account.js';
import { InMemoryPostRepository } from '../../src/posts/in-memory-post.repository.js';
import { POST_REPOSITORY } from '../../src/posts/post.repository.js';
import { createAuthTestApp } from '../support/create-auth-test-app.js';

describe('Posts API security and abuse cases', () => {
  let app: INestApplication;
  let close: () => Promise<void>;
  let posts: InMemoryPostRepository;
  let users: {
    findByEmail(
      email: string,
    ): Promise<{ accountType: string; adminRole: string } | null>;
  };
  let previousProvisioningSecret: string | undefined;
  let counter = 0;
  const PROVISIONING_SECRET = 's9-test-provisioning-secret';

  const member = { email: '', password: 'password-123', token: '', userId: '' };
  const otherMember = {
    email: '',
    password: 'password-123',
    token: '',
    userId: '',
  };
  const business = {
    email: '',
    password: 'password-123',
    token: '',
    userId: '',
  };
  const admin = { email: '', password: 'password-123', token: '', userId: '' };

  beforeAll(async () => {
    previousProvisioningSecret = process.env[ACCOUNT_PROVISIONING_SECRET_ENV];
    process.env[ACCOUNT_PROVISIONING_SECRET_ENV] = PROVISIONING_SECRET;

    posts = new InMemoryPostRepository();
    const created = await createAuthTestApp({
      overrides: [{ token: POST_REPOSITORY, value: posts }],
    });
    app = created.app;
    close = created.close;
    users = created.users;

    counter += 1;
    member.email = `s9-member-${counter}@example.com`;
    otherMember.email = `s9-member-${counter + 1}@example.com`;
    business.email = `s9-business-${counter}@example.com`;
    admin.email = `s9-admin-${counter}@example.com`;

    const register = async (account: typeof member, role?: string) => {
      const response = await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({
          email: account.email,
          password: account.password,
          displayName: account.email.split('@')[0],
          ...(role ? { role } : {}),
        });
      expect(response.status).toBe(201);
      account.token = response.body.accessToken;
      account.userId = response.body.user.id;
    };

    const provision = async (
      account: typeof business,
      accountType: string,
      adminRole: string,
    ) => {
      const response = await request(app.getHttpServer())
        .post('/api/v1/accounts/provision')
        .send({
          email: account.email,
          password: account.password,
          displayName: account.email.split('@')[0],
          accountType,
          adminRole,
          secret: PROVISIONING_SECRET,
        });
      expect(response.status).toBe(201);
      account.userId = response.body.userId;

      // Provisioning deliberately does not issue a token. Sign in through the
      // normal endpoint so these tests exercise the real login path too.
      const login = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: account.email, password: account.password });
      expect(login.status).toBe(200);
      account.token = login.body.accessToken;
    };

    await register(member);
    await register(otherMember);
    await provision(business, 'BUSINESS', 'NONE');
    await provision(admin, 'MEMBER', 'ADMIN');
  });

  afterAll(async () => {
    await close();
    if (previousProvisioningSecret === undefined) {
      delete process.env[ACCOUNT_PROVISIONING_SECRET_ENV];
    } else {
      process.env[ACCOUNT_PROVISIONING_SECRET_ENV] = previousProvisioningSecret;
    }
  });

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function createMoment(
    token: string,
    body: unknown = { body: 'A view from Da Lat' },
  ) {
    return request(app.getHttpServer())
      .post('/api/v1/posts/moments')
      .set(auth(token))
      .send(body as object);
  }

  async function createPromotion(
    token: string,
    body: unknown = { body: 'City tour, 20% off' },
  ) {
    return request(app.getHttpServer())
      .post('/api/v1/posts/promotions')
      .set(auth(token))
      .send(body as object);
  }

  it('S9-A01: unauthenticated create, like, comment, feed and delete are rejected', async () => {
    const http = request(app.getHttpServer());
    expect(
      (await http.post('/api/v1/posts/moments').send({ body: 'x' })).status,
    ).toBe(401);
    expect(
      (await http.post('/api/v1/posts/promotions').send({ body: 'x' })).status,
    ).toBe(401);
    expect((await http.get('/api/v1/posts')).status).toBe(401);
    expect((await http.get('/api/v1/posts/pending')).status).toBe(401);
    expect((await http.post('/api/v1/posts/p000/like')).status).toBe(401);
    expect(
      (await http.post('/api/v1/posts/p000/comments').send({ body: 'x' }))
        .status,
    ).toBe(401);
    expect((await http.delete('/api/v1/posts/p000')).status).toBe(401);
    expect(
      (
        await http
          .put('/api/v1/posts/p000/decision')
          .send({ status: 'APPROVED' })
      ).status,
    ).toBe(401);
  });

  it('S9-A02: a member can create and view a moment post', async () => {
    const created = await createMoment(member.token);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      kind: 'MOMENT',
      authorId: member.userId,
      status: null,
      body: 'A view from Da Lat',
    });
    const feed = await request(app.getHttpServer())
      .get('/api/v1/posts')
      .set(auth(member.token));
    expect(feed.status).toBe(200);
    expect(
      feed.body.items.some(
        (post: { id: string }) => post.id === created.body.id,
      ),
    ).toBe(true);
    const detail = await request(app.getHttpServer())
      .get(`/api/v1/posts/${created.body.id}`)
      .set(auth(member.token));
    expect(detail.status).toBe(200);
    expect(detail.body.body).toBe('A view from Da Lat');
  });

  it('S9-A03: registration and moment creation ignore forged role/type/author fields', async () => {
    const forged = await createMoment(member.token, {
      body: 'Forged promotional post',
      kind: 'PROMOTIONAL',
      type: 'PROMOTIONAL',
      role: 'BUSINESS',
      accountType: 'BUSINESS',
      authorId: otherMember.userId,
    });
    expect(forged.status).toBe(400);
    expect(forged.body.code).toBe('INVALID_REQUEST_BODY');

    const promotion = await createPromotion(member.token);
    expect(promotion.status).toBe(403);
    expect(promotion.body.code).toBe('FORBIDDEN');
  });

  it('S9-A04: a business account is always the authenticated author and cannot impersonate', async () => {
    const forged = await createMoment(business.token, {
      body: 'Impersonated member moment',
      authorId: member.userId,
    });
    expect(forged.status).toBe(400);

    const promotion = await createPromotion(business.token);
    expect(promotion.status).toBe(201);
    expect(promotion.body).toMatchObject({
      kind: 'PROMOTIONAL',
      authorId: business.userId,
      status: 'PENDING',
    });

    const feed = await request(app.getHttpServer())
      .get('/api/v1/posts')
      .set(auth(member.token));
    expect(
      feed.body.items.some(
        (post: { id: string }) => post.id === promotion.body.id,
      ),
    ).toBe(false);
    const detail = await request(app.getHttpServer())
      .get(`/api/v1/posts/${promotion.body.id}`)
      .set(auth(member.token));
    expect(detail.status).toBe(404);

    return promotion.body.id as string;
  });

  let pendingPromotionId: string;

  it('S9-A05: only an admin can inspect pending promotions or decide them', async () => {
    const promotion = await createPromotion(business.token, {
      body: 'Pending city pass offer',
    });
    pendingPromotionId = promotion.body.id as string;

    expect(
      (
        await request(app.getHttpServer())
          .get('/api/v1/posts/pending')
          .set(auth(member.token))
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app.getHttpServer())
          .get('/api/v1/posts/pending')
          .set(auth(business.token))
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app.getHttpServer())
          .put(`/api/v1/posts/${pendingPromotionId}/decision`)
          .set(auth(member.token))
          .send({ status: 'APPROVED' })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app.getHttpServer())
          .put(`/api/v1/posts/${pendingPromotionId}/decision`)
          .set(auth(member.token))
          .send({ status: 'APPROVED', role: 'ADMIN' })
      ).status,
    ).toBe(403);

    const queue = await request(app.getHttpServer())
      .get('/api/v1/posts/pending')
      .set(auth(admin.token));
    expect(queue.status).toBe(200);
    expect(
      queue.body.items.some(
        (post: { id: string }) => post.id === pendingPromotionId,
      ),
    ).toBe(true);
  });

  it('S9-A06: a business admin cannot approve its own pending post', async () => {
    const businessAdmin = {
      email: `s9-business-admin-${counter}@example.com`,
      password: 'password-123',
      token: '',
      userId: '',
    };
    const provision = await request(app.getHttpServer())
      .post('/api/v1/accounts/provision')
      .send({
        email: businessAdmin.email,
        password: businessAdmin.password,
        displayName: 'Business admin',
        accountType: 'BUSINESS',
        adminRole: 'ADMIN',
        secret: PROVISIONING_SECRET,
      });
    expect(provision.status).toBe(201);
    businessAdmin.userId = provision.body.userId;

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: businessAdmin.email, password: businessAdmin.password });
    expect(login.status).toBe(200);
    businessAdmin.token = login.body.accessToken;

    const promotion = await createPromotion(businessAdmin.token);
    const decision = await request(app.getHttpServer())
      .put(`/api/v1/posts/${promotion.body.id}/decision`)
      .set(auth(businessAdmin.token))
      .send({ status: 'APPROVED' });
    expect(decision.status).toBe(404);
    expect(decision.body.code).toBe('POST_NOT_FOUND');

    const approved = await request(app.getHttpServer())
      .put(`/api/v1/posts/${promotion.body.id}/decision`)
      .set(auth(admin.token))
      .send({ status: 'APPROVED' });
    expect(approved.status).toBe(200);
  });

  it('S9-A07: approval makes a promotion visible; rejection keeps it hidden', async () => {
    const rejected = await createPromotion(business.token, {
      body: 'Will be rejected',
    });
    const decided = await request(app.getHttpServer())
      .put(`/api/v1/posts/${pendingPromotionId}/decision`)
      .set(auth(admin.token))
      .send({ status: 'APPROVED' });
    expect(decided.status).toBe(200);
    expect(decided.body.status).toBe('APPROVED');

    const feed = await request(app.getHttpServer())
      .get('/api/v1/posts')
      .set(auth(member.token));
    expect(
      feed.body.items.some(
        (post: { id: string }) => post.id === pendingPromotionId,
      ),
    ).toBe(true);
    expect(
      feed.body.items.some(
        (post: { id: string }) => post.id === rejected.body.id,
      ),
    ).toBe(false);
    expect(
      (
        await request(app.getHttpServer())
          .get(`/api/v1/posts/${rejected.body.id}`)
          .set(auth(member.token))
      ).status,
    ).toBe(404);

    const reject = await request(app.getHttpServer())
      .put(`/api/v1/posts/${rejected.body.id}/decision`)
      .set(auth(admin.token))
      .send({ status: 'REJECTED' });
    expect(reject.status).toBe(200);
    const queue = await request(app.getHttpServer())
      .get('/api/v1/posts/pending')
      .set(auth(admin.token));
    expect(
      queue.body.items.some(
        (post: { id: string }) => post.id === rejected.body.id,
      ),
    ).toBe(false);
  });

  it('S9-A08: duplicate and concurrent likes do not create duplicate records', async () => {
    const moment = await createMoment(member.token);
    const id = moment.body.id as string;
    const like = () =>
      request(app.getHttpServer())
        .post(`/api/v1/posts/${id}/like`)
        .set(auth(member.token));
    const firstLike = await like();
    expect(firstLike.status).toBe(200);
    const secondLike = await like();
    expect(secondLike.status).toBe(200);
    const concurrent = await Promise.all([
      like(),
      like(),
      like(),
      like(),
      like(),
    ]);
    expect(concurrent.map((response) => response.status)).toEqual([
      200, 200, 200, 200, 200,
    ]);
    const detail = await request(app.getHttpServer())
      .get(`/api/v1/posts/${id}`)
      .set(auth(member.token));
    expect(detail.body.likeCount).toBe(1);
    expect(detail.body.likedByMe).toBe(true);

    expect(
      (
        await request(app.getHttpServer())
          .delete(`/api/v1/posts/${id}/like`)
          .set(auth(member.token))
      ).status,
    ).toBe(200);
    const afterUnlike = await request(app.getHttpServer())
      .get(`/api/v1/posts/${id}`)
      .set(auth(member.token));
    expect(afterUnlike.body.likeCount).toBe(0);
    expect(afterUnlike.body.likedByMe).toBe(false);
  });

  it('S9-A09: ownership is enforced on posts, comments and likes', async () => {
    const moment = await createMoment(member.token);
    const id = moment.body.id as string;
    const comment = await request(app.getHttpServer())
      .post(`/api/v1/posts/${id}/comments`)
      .set(auth(member.token))
      .send({ body: 'Nice view' });
    expect(comment.status).toBe(201);
    const commentId = comment.body.id as string;

    const list = await request(app.getHttpServer())
      .get(`/api/v1/posts/${id}/comments`)
      .set(auth(otherMember.token));
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);

    expect(
      (
        await request(app.getHttpServer())
          .delete(`/api/v1/posts/${id}/comments/${commentId}`)
          .set(auth(otherMember.token))
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app.getHttpServer())
          .delete(`/api/v1/posts/${id}`)
          .set(auth(otherMember.token))
      ).status,
    ).toBe(404);

    expect(
      (
        await request(app.getHttpServer())
          .delete(`/api/v1/posts/${id}/comments/${commentId}`)
          .set(auth(member.token))
      ).status,
    ).toBe(200);
    expect(
      (
        await request(app.getHttpServer())
          .delete(`/api/v1/posts/${id}`)
          .set(auth(member.token))
      ).status,
    ).toBe(200);
    expect(
      (
        await request(app.getHttpServer())
          .get(`/api/v1/posts/${id}`)
          .set(auth(member.token))
      ).status,
    ).toBe(404);
  });

  it('S9-A10: invalid, oversized and forged content is rejected', async () => {
    expect((await createMoment(member.token, {})).status).toBe(400);
    expect((await createMoment(member.token, { body: 42 })).status).toBe(400);
    expect(
      (await createMoment(member.token, { body: 'x'.repeat(501) })).status,
    ).toBe(400);
    expect(
      (await createPromotion(business.token, { body: 'x'.repeat(501) })).status,
    ).toBe(400);
    const moment = await createMoment(member.token);
    const id = moment.body.id as string;
    expect(
      (
        await request(app.getHttpServer())
          .post(`/api/v1/posts/${id}/comments`)
          .set(auth(member.token))
          .send({ body: '' })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app.getHttpServer())
          .post(`/api/v1/posts/${id}/comments`)
          .set(auth(member.token))
          .send({ body: 'x'.repeat(301) })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app.getHttpServer())
          .post(`/api/v1/posts/${id}/comments`)
          .set(auth(member.token))
          .send({ body: 'ok', authorId: otherMember.userId })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app.getHttpServer())
          .get('/api/v1/posts?limit=101')
          .set(auth(member.token))
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app.getHttpServer())
          .put(`/api/v1/posts/${randomUUID()}/decision`)
          .set(auth(admin.token))
          .send({ status: 'VISIBLE' })
      ).status,
    ).toBe(400);
  });

  it('S9-A13: moderation rejects unexpected role-like fields', async () => {
    const promotion = await createPromotion(business.token);

    for (const field of ['type', 'role']) {
      const decision = await request(app.getHttpServer())
        .put(`/api/v1/posts/${promotion.body.id}/decision`)
        .set(auth(admin.token))
        .send({ status: 'APPROVED', [field]: 'ADMIN' });
      expect(decision.status).toBe(400);
      expect(decision.body.code).toBe('INVALID_REQUEST_BODY');
    }

    const valid = await request(app.getHttpServer())
      .put(`/api/v1/posts/${promotion.body.id}/decision`)
      .set(auth(admin.token))
      .send({ status: 'APPROVED' });
    expect(valid.status).toBe(200);
  });

  it('S9-A14: registration with forged roles stays MEMBER and NONE', async () => {
    const email = `s9-forged-registration-${counter}@example.com`;
    const registered = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        email,
        password: 'password-123',
        displayName: 'Forged registration',
        role: 'ADMIN',
        adminRole: 'ADMIN',
        accountType: 'BUSINESS',
      });

    expect(registered.status).toBe(201);
    const stored = await users.findByEmail(email);
    expect(stored).toMatchObject({ accountType: 'MEMBER', adminRole: 'NONE' });

    const promotion = await request(app.getHttpServer())
      .post('/api/v1/posts/promotions')
      .set(auth(registered.body.accessToken))
      .send({ body: 'Escalated offer' });
    expect(promotion.status).toBe(403);

    const queue = await request(app.getHttpServer())
      .get('/api/v1/posts/pending')
      .set(auth(registered.body.accessToken));
    expect(queue.status).toBe(403);
  });

  it('S9-A15: hidden and nonexistent posts are not available for interaction', async () => {
    const moment = await createMoment(member.token);
    const momentId = moment.body.id as string;
    const hidden = await createPromotion(business.token, {
      body: 'No interaction until approved',
    });
    const hiddenId = hidden.body.id as string;
    const missingId = randomUUID();

    const interacted = async (postId: string, token: string) => ({
      like: await request(app.getHttpServer())
        .post(`/api/v1/posts/${postId}/like`)
        .set(auth(token)),
      unlike: await request(app.getHttpServer())
        .delete(`/api/v1/posts/${postId}/like`)
        .set(auth(token)),
      comment: await request(app.getHttpServer())
        .post(`/api/v1/posts/${postId}/comments`)
        .set(auth(token))
        .send({ body: 'Hidden reply' }),
      comments: await request(app.getHttpServer())
        .get(`/api/v1/posts/${postId}/comments`)
        .set(auth(token)),
    });

    // A pending promotion is hidden from every social-interaction path.
    const pending = await interacted(hiddenId, member.token);
    for (const response of Object.values(pending)) {
      expect(response.status).toBe(404);
      expect(response.body.code).toBe('POST_NOT_FOUND');
      expect(JSON.stringify(response.body)).not.toContain('No interaction');
    }

    const missing = await interacted(missingId, member.token);
    for (const response of Object.values(missing)) {
      expect(response.status).toBe(404);
      expect(response.body.code).toBe('POST_NOT_FOUND');
    }

    // The approved promotion and an ordinary moment remain fully usable.
    await request(app.getHttpServer())
      .put(`/api/v1/posts/${hiddenId}/decision`)
      .set(auth(admin.token))
      .send({ status: 'APPROVED' })
      .expect(200);

    const approved = await interacted(hiddenId, member.token);
    expect(approved.like.status).toBe(200);
    expect(approved.unlike.status).toBe(200);
    expect(approved.comment.status).toBe(201);
    expect(approved.comments.status).toBe(200);
    expect(approved.comments.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ body: 'Hidden reply' }),
      ]),
    );

    const visibleMoment = await interacted(momentId, member.token);
    expect(visibleMoment.like.status).toBe(200);
    expect(visibleMoment.unlike.status).toBe(200);
    expect(visibleMoment.comment.status).toBe(201);
    expect(visibleMoment.comments.status).toBe(200);
  });

  it('S9-A16: a rejected promotion cannot be liked or commented on', async () => {
    const rejected = await createPromotion(business.token, {
      body: 'Rejected offer is private',
    });
    const rejectedId = rejected.body.id as string;

    await request(app.getHttpServer())
      .put(`/api/v1/posts/${rejectedId}/decision`)
      .set(auth(admin.token))
      .send({ status: 'REJECTED' })
      .expect(200);

    const results = await (async () => ({
      like: await request(app.getHttpServer())
        .post(`/api/v1/posts/${rejectedId}/like`)
        .set(auth(member.token)),
      unlike: await request(app.getHttpServer())
        .delete(`/api/v1/posts/${rejectedId}/like`)
        .set(auth(member.token)),
      comment: await request(app.getHttpServer())
        .post(`/api/v1/posts/${rejectedId}/comments`)
        .set(auth(member.token))
        .send({ body: 'Should not persist' }),
      comments: await request(app.getHttpServer())
        .get(`/api/v1/posts/${rejectedId}/comments`)
        .set(auth(member.token)),
    }))();

    for (const response of Object.values(results)) {
      expect(response.status).toBe(404);
      expect(response.body.code).toBe('POST_NOT_FOUND');
      expect(JSON.stringify(response.body)).not.toContain(
        'Rejected offer is private',
      );
    }
  });

  it('S9-A12: Unicode Vietnamese content survives create, feed, detail and comments', async () => {
    const body = 'Đi chợ ngày cuối tuần, thấy một quán cà phê rất ấm.';
    const created = await createMoment(member.token, { body });
    expect(created.status).toBe(201);
    expect(created.headers['content-type']).toContain('application/json');
    expect(created.body.body).toBe(body);
    expect(created.body.body).not.toContain('Ã');

    const feed = await request(app.getHttpServer())
      .get('/api/v1/posts')
      .set(auth(member.token));
    expect(feed.status).toBe(200);
    expect(feed.headers['content-type']).toContain('charset=utf-8');
    expect(
      feed.body.items.find(
        (post: { id: string }) => post.id === created.body.id,
      )?.body,
    ).toBe(body);

    const detail = await request(app.getHttpServer())
      .get(`/api/v1/posts/${created.body.id}`)
      .set(auth(member.token));
    expect(detail.status).toBe(200);
    expect(detail.body.body).toBe(body);

    const commentBody = 'Quán này có bánh mì rất ngon.';
    const comment = await request(app.getHttpServer())
      .post(`/api/v1/posts/${created.body.id}/comments`)
      .set(auth(member.token))
      .send({ body: commentBody });
    expect(comment.status).toBe(201);
    expect(comment.body.body).toBe(commentBody);

    const comments = await request(app.getHttpServer())
      .get(`/api/v1/posts/${created.body.id}/comments`)
      .set(auth(member.token));
    expect(comments.status).toBe(200);
    expect(comments.body.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ body: commentBody })]),
    );

    const like = await request(app.getHttpServer())
      .post(`/api/v1/posts/${created.body.id}/like`)
      .set(auth(member.token));
    // A repeat like is idempotent: the server replies 200 without a second row.
    expect([200, 201]).toContain(like.status);
    const afterLike = await request(app.getHttpServer())
      .get(`/api/v1/posts/${created.body.id}`)
      .set(auth(member.token));
    expect(afterLike.body.likeCount).toBe(1);
    expect(afterLike.body.commentCount).toBe(1);
    expect(afterLike.body.body).toBe(body);
  });

  it('S9-A11: role gates apply on direct calls, including privileged provisioning', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/accounts/provision')
      .send({
        email: `s9-forged-${counter}@example.com`,
        password: 'password-123',
        displayName: 'Forged',
        accountType: 'BUSINESS',
        adminRole: 'ADMIN',
        secret: 'wrong-secret',
      });
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('FORBIDDEN');
    expect(
      (
        await request(app.getHttpServer())
          .get('/api/v1/posts/mine')
          .set(auth(business.token))
      ).status,
    ).toBe(200);
  });
});
