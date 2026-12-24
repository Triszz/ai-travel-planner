import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  InMemoryCompanionRepository,
  type KnownCompanionMember,
} from '../../src/companions/in-memory-companion.repository.js';
import { COMPANION_REPOSITORY } from '../../src/companions/companion.repository.js';
import { MEMBER_PROFILE_REPOSITORY } from '../../src/profile/member-profile.repository.js';
import type { InMemoryMemberProfileRepository } from '../../src/profile/in-memory-member-profile.repository.js';
import { createAuthTestApp } from '../support/create-auth-test-app.js';
import { registerUser } from '../support/register-user.js';

/**
 * Travel Companions over the real HTTP stack: the real guards, the real
 * controller and service, and an in-memory companion store.
 *
 * TC-E2E-*: every case is a request a client could actually make, including
 * the ones that try to act on someone else.
 */
describe('Travel Companions API', () => {
  let app: INestApplication;
  let close: () => Promise<void>;
  let companions: InMemoryCompanionRepository;
  let profiles: InMemoryMemberProfileRepository;

  const an = { userId: '', bearer: '' };
  const binh = { userId: '', bearer: '' };
  const chi = { userId: '', bearer: '' };

  beforeAll(async () => {
    companions = new InMemoryCompanionRepository();
    const created = await createAuthTestApp({
      overrides: [{ token: COMPANION_REPOSITORY, value: companions }],
    });
    app = created.app;
    close = created.close;
    profiles = app.get(MEMBER_PROFILE_REPOSITORY);

    for (const account of [an, binh, chi]) {
      const user = await registerUser(app, 'CompanionUser');
      account.userId = user.userId;
      account.bearer = user.bearer;
    }

    // The companion store reads names and interests from what the app knows;
    // here they are seeded to the same rows the profile API would write.
    const seed = (id: string, member: KnownCompanionMember) =>
      companions.seedMember(id, member);
    seed(an.userId, { displayName: 'An', interests: ['food', 'history'] });
    seed(binh.userId, { displayName: 'Binh', interests: ['food', 'art'] });
    seed(chi.userId, { displayName: 'Chi', interests: ['nature'] });
    await profiles.saveInterests(an.userId, ['food', 'history']);
    await profiles.saveInterests(binh.userId, ['food', 'art']);
    await profiles.saveInterests(chi.userId, ['nature']);
  });

  afterAll(async () => {
    await close();
  });

  beforeEach(async () => {
    // Each case starts from "nobody opted in and nobody blocked anyone".
    await companions.optOut(an.userId);
    await companions.optOut(binh.userId);
    await companions.optOut(chi.userId);
    await companions.unblock(an.userId, binh.userId);
    await companions.unblock(binh.userId, an.userId);
  });

  const http = () => request(app.getHttpServer());

  it('TC-E2E-01: every route needs a token', async () => {
    for (const [method, path] of [
      ['get', '/api/v1/companions/me'],
      ['put', '/api/v1/companions/me/opt-in'],
      ['delete', '/api/v1/companions/me/opt-in'],
      ['get', '/api/v1/companions/candidates'],
      ['get', '/api/v1/companions/blocks'],
      ['put', `/api/v1/companions/blocks/${binh.userId}`],
      ['delete', `/api/v1/companions/blocks/${binh.userId}`],
      ['get', '/api/v1/companions/reports/mine'],
      ['post', '/api/v1/companions/reports'],
      ['get', '/api/v1/companions/reports'],
    ] as const) {
      const response = await http()[method](path);
      expect(response.status, `${method.toUpperCase()} ${path}`).toBe(401);
    }
  });

  it('TC-E2E-02: opt-in and opt-out round-trip through HTTP', async () => {
    const before = await http()
      .get('/api/v1/companions/me')
      .set('Authorization', an.bearer)
      .expect(200);
    expect(before.body).toEqual({ optedIn: false, optedInAt: null });

    const opted = await http()
      .put('/api/v1/companions/me/opt-in')
      .set('Authorization', an.bearer)
      .expect(200);
    expect(opted.body.optedIn).toBe(true);

    const after = await http()
      .get('/api/v1/companions/me')
      .set('Authorization', an.bearer)
      .expect(200);
    expect(after.body.optedIn).toBe(true);

    const out = await http()
      .delete('/api/v1/companions/me/opt-in')
      .set('Authorization', an.bearer)
      .expect(200);
    expect(out.body).toEqual({ optedIn: false, optedInAt: null });
  });

  it('TC-E2E-03: candidates are opted-in members only, never the caller', async () => {
    await http()
      .put('/api/v1/companions/me/opt-in')
      .set('Authorization', an.bearer)
      .expect(200);
    await http()
      .put('/api/v1/companions/me/opt-in')
      .set('Authorization', binh.bearer)
      .expect(200);

    const list = await http()
      .get('/api/v1/companions/candidates')
      .set('Authorization', an.bearer)
      .expect(200);

    const ids = list.body.items.map((item: { userId: string }) => item.userId);
    expect(ids).toEqual([binh.userId]);
    expect(ids).not.toContain(an.userId);
    // Chi never opted in.
    expect(ids).not.toContain(chi.userId);
    // An {food, history} vs Binh {food, art}: 1 shared of 3 union = 33.
    expect(list.body.items[0].score).toBe(33);
    expect(list.body.items[0].explanation).toBe('You both like food.');
  });

  it('TC-E2E-04: no email or private field is exposed to a candidate', async () => {
    await http()
      .put('/api/v1/companions/me/opt-in')
      .set('Authorization', an.bearer)
      .expect(200);
    await http()
      .put('/api/v1/companions/me/opt-in')
      .set('Authorization', binh.bearer)
      .expect(200);

    const list = await http()
      .get('/api/v1/companions/candidates')
      .set('Authorization', an.bearer)
      .expect(200);

    const serialized = JSON.stringify(list.body);
    expect(serialized).not.toMatch(/@[a-z0-9.-]+\.[a-z]{2,}/i);
    expect(serialized).not.toContain('passwordHash');
    expect(serialized).not.toContain('accountType');
    expect(Object.keys(list.body.items[0]).sort()).toEqual([
      'displayName',
      'explanation',
      'score',
      'sharedInterests',
      'userId',
    ]);
  });

  it('TC-E2E-05: a block hides both members from each other', async () => {
    for (const account of [an, binh]) {
      await http()
        .put('/api/v1/companions/me/opt-in')
        .set('Authorization', account.bearer)
        .expect(200);
    }

    const blocked = await http()
      .put(`/api/v1/companions/blocks/${binh.userId}`)
      .set('Authorization', an.bearer)
      .expect(200);
    expect(blocked.body).toEqual({ userId: binh.userId, blocked: true });

    for (const account of [an, binh]) {
      const list = await http()
        .get('/api/v1/companions/candidates')
        .set('Authorization', account.bearer)
        .expect(200);
      expect(list.body.items).toEqual([]);
    }

    const blocks = await http()
      .get('/api/v1/companions/blocks')
      .set('Authorization', an.bearer)
      .expect(200);
    expect(blocks.body[0].userId).toBe(binh.userId);

    // A duplicate block is still a success.
    await http()
      .put(`/api/v1/companions/blocks/${binh.userId}`)
      .set('Authorization', an.bearer)
      .expect(200);

    await http()
      .delete(`/api/v1/companions/blocks/${binh.userId}`)
      .set('Authorization', an.bearer)
      .expect(200);

    const restored = await http()
      .get('/api/v1/companions/candidates')
      .set('Authorization', an.bearer)
      .expect(200);
    expect(
      restored.body.items.map((i: { userId: string }) => i.userId),
    ).toEqual([binh.userId]);
  });

  it('TC-E2E-06: a member cannot block themselves', async () => {
    const response = await http()
      .put(`/api/v1/companions/blocks/${an.userId}`)
      .set('Authorization', an.bearer);

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('INVALID_REQUEST_BODY');
  });

  it('TC-E2E-07: a report is stored, deduped and private to its reporter', async () => {
    const first = await http()
      .post('/api/v1/companions/reports')
      .set('Authorization', an.bearer)
      .send({
        userId: binh.userId,
        category: 'harassment',
        detail: 'Sent repeated unwanted messages.',
      })
      .expect(201);

    const second = await http()
      .post('/api/v1/companions/reports')
      .set('Authorization', an.bearer)
      .send({
        userId: binh.userId,
        category: 'harassment',
        detail: 'Sent repeated unwanted messages.',
      })
      .expect(201);
    expect(second.body.id).toBe(first.body.id);

    const mine = await http()
      .get('/api/v1/companions/reports/mine')
      .set('Authorization', an.bearer)
      .expect(200);
    expect(mine.body).toHaveLength(1);

    // The reported member sees nothing, and cannot read the reporter's list.
    const theirs = await http()
      .get('/api/v1/companions/reports/mine')
      .set('Authorization', binh.bearer)
      .expect(200);
    expect(theirs.body).toEqual([]);
  });

  it('TC-E2E-08: a report validates its target, category and detail', async () => {
    const self = await http()
      .post('/api/v1/companions/reports')
      .set('Authorization', an.bearer)
      .send({ userId: an.userId, category: 'spam', detail: 'me' });
    expect(self.status).toBe(400);

    const badCategory = await http()
      .post('/api/v1/companions/reports')
      .set('Authorization', an.bearer)
      .send({ userId: binh.userId, category: 'nonsense', detail: 'x' });
    expect(badCategory.status).toBe(400);

    const emptyDetail = await http()
      .post('/api/v1/companions/reports')
      .set('Authorization', an.bearer)
      .send({ userId: binh.userId, category: 'spam', detail: ' ' });
    expect(emptyDetail.status).toBe(400);

    const unknown = await http()
      .post('/api/v1/companions/reports')
      .set('Authorization', an.bearer)
      .send({
        userId: '00000000-0000-4000-8000-000000000000',
        category: 'spam',
        detail: 'x',
      });
    expect(unknown.status).toBe(404);
  });

  it('TC-E2E-09: only an admin reads the moderation queue', async () => {
    await http()
      .post('/api/v1/companions/reports')
      .set('Authorization', an.bearer)
      .send({ userId: binh.userId, category: 'spam', detail: 'x' })
      .expect(201);

    const refused = await http()
      .get('/api/v1/companions/reports')
      .set('Authorization', an.bearer);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('FORBIDDEN');
  });
});
