import { randomUUID } from 'node:crypto';

import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ACCOUNT_PROVISIONING_SECRET_ENV } from '../../src/auth/accounts/account.js';
import { AGENT_MODEL } from '../../src/agent/http/agent.module.js';
import type {
  ModelProvider,
  ModelRequest,
  ModelResponse,
} from '../../src/agent/port/model-provider.js';
import {
  COLLECTION_DISALLOWED_TOOL_NAMES,
  COLLECTION_TOOL_NAMES,
} from '../../src/agent/collection/collection-tools.js';
import { SEVEN_TOOL_NAMES } from '../../src/agent/tools/registry.js';
import { InMemoryPlaceRepository } from '../../src/places/repositories/in-memory/in-memory-place.repository.js';
import { PLACE_REPOSITORY } from '../../src/places/repositories/repository.tokens.js';
import { InMemoryPostRepository } from '../../src/posts/in-memory-post.repository.js';
import { POST_REPOSITORY } from '../../src/posts/post.repository.js';
import { createAuthTestApp } from '../support/create-auth-test-app.js';
import {
  collectionResponseJson,
  COLLECTION_RESPONSE_JSON,
} from '../support/collection-model-fixture.js';
import { testPlace } from '../support/rule-sources.js';

/**
 * T-A5 (Phase B) / PA#6 P3: "A promotional post appears only after an admin
 * approves it, and never reaches the agent."
 *
 * Two independent properties, exercised through the real HTTP stack (real
 * JWT guard, real PostsService/PlanningRunService, in-memory repositories —
 * the established harness; there is no database in this environment):
 *
 * P3-A..C (publication): a BUSINESS account creates a PROMOTIONAL post in
 * PENDING; only an ADMIN (who is not the author) may decide it via
 * `PUT /posts/:postId/decision`; the public feed/detail surface
 * (`listVisible`/`findVisible`: MOMENT:VISIBLE or PROMOTIONAL:APPROVED in
 * both repositories) shows it only after approval.
 *
 * P3-D..F (agent isolation): promotional content — pending, approved, or
 * rejected — never reaches the Agent. `AgentDependencies` has no post
 * dependency at all; the seven tools read places/menus only from
 * `PlaceRepository`. A scripted fake model drives real `search_places` +
 * `get_menu` calls through a real planning run, and the unique sentinel
 * strings in post bodies must appear nowhere in model requests (system,
 * messages, tool results), and approval must not add anything to the
 * trusted place repository.
 */

const DATE = '2026-12-14';

const SENTINEL_PENDING = 'PROMO_SENTINEL_PENDING_7F3A';
const SENTINEL_APPROVED = 'PROMO_SENTINEL_APPROVED_9B2C';
const SENTINEL_REJECTED = 'PROMO_SENTINEL_REJECTED_5E8D';
const SENTINEL_MOMENT = 'MOMENT_SENTINEL_CONTROL_3C7E';
const PROMO_PLACE_ID = 'promo-place-sentinel';

const COLLECTION_PLACE_IDS = [
  'p001',
  'p002',
  'p003',
  'p004',
  'p005',
  'p006',
  'p007',
  'p008',
] as const;

const intent = {
  prompt: 'A museum day',
  date: DATE,
  hoursFrom: '09:00',
  hoursTo: '17:00',
  startingPoint: 'p001',
};

interface Account {
  email: string;
  password: string;
  token: string;
  userId: string;
}

function account(suffix: string): Account {
  return {
    email: `p3-${suffix}-${randomUUID().slice(0, 8)}@example.com`,
    password: 'password-123',
    token: '',
    userId: '',
  };
}

describe('P3 promotional approval and agent isolation (T-A5)', () => {
  let app: INestApplication;
  let close: () => Promise<void>;
  let posts: InMemoryPostRepository;
  let places: InMemoryPlaceRepository;
  let script: ModelResponse[];
  let modelRequests: ModelRequest[];
  let previousProvisioningSecret: string | undefined;

  const PROVISIONING_SECRET = 'p3-test-provisioning-secret';
  const member = account('member');
  const business = account('business');
  const otherBusiness = account('other-business');
  const businessAdmin = account('business-admin');
  const admin = account('admin');

  beforeAll(async () => {
    previousProvisioningSecret = process.env[ACCOUNT_PROVISIONING_SECRET_ENV];
    process.env[ACCOUNT_PROVISIONING_SECRET_ENV] = PROVISIONING_SECRET;

    script = [];
    modelRequests = [];
    posts = new InMemoryPostRepository();
    places = new InMemoryPlaceRepository(
      COLLECTION_PLACE_IDS.map((id) => testPlace(id)),
    );

    const fake: ModelProvider = {
      id: 'fake-model',
      complete: async (request_) => {
        modelRequests.push(request_ as ModelRequest);
        return (
          script.shift() ?? { kind: 'final', content: COLLECTION_RESPONSE_JSON }
        );
      },
    };

    const created = await createAuthTestApp({
      overrides: [
        { token: POST_REPOSITORY, value: posts },
        { token: PLACE_REPOSITORY, value: places },
        { token: AGENT_MODEL, value: fake },
      ],
    });
    app = created.app;
    close = created.close;

    const register = async (target: Account) => {
      const response = await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({
          email: target.email,
          password: target.password,
          displayName: target.email.split('@')[0],
        });
      expect(response.status).toBe(201);
      target.token = response.body.accessToken as string;
      target.userId = response.body.user.id as string;
    };

    const provision = async (
      target: Account,
      accountType: string,
      adminRole: string,
    ) => {
      const response = await request(app.getHttpServer())
        .post('/api/v1/accounts/provision')
        .send({
          email: target.email,
          password: target.password,
          displayName: target.email.split('@')[0],
          accountType,
          adminRole,
          secret: PROVISIONING_SECRET,
        });
      expect(response.status).toBe(201);
      target.userId = response.body.userId as string;

      const login = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: target.email, password: target.password });
      expect(login.status).toBe(200);
      target.token = login.body.accessToken as string;
    };

    await register(member);
    await provision(business, 'BUSINESS', 'NONE');
    await provision(otherBusiness, 'BUSINESS', 'NONE');
    await provision(businessAdmin, 'BUSINESS', 'ADMIN');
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

  beforeEach(() => {
    script = [];
    modelRequests = [];
  });

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const http = () => request(app.getHttpServer());

  async function createPromotion(token: string, body: unknown) {
    return http()
      .post('/api/v1/posts/promotions')
      .set(auth(token))
      .send(body as object);
  }

  async function decide(token: string, postId: string, status: string) {
    return http()
      .put(`/api/v1/posts/${postId}/decision`)
      .set(auth(token))
      .send({ status });
  }

  async function feedItems(token: string) {
    const response = await http().get('/api/v1/posts').set(auth(token));
    expect(response.status).toBe(200);
    return response.body.items as { id: string; body: string }[];
  }

  async function myItems(token: string) {
    const response = await http().get('/api/v1/posts/mine').set(auth(token));
    expect(response.status).toBe(200);
    return response.body.items as {
      id: string;
      body: string;
      status: string | null;
    }[];
  }

  /** Drives one planning run whose model calls search_places then get_menu. */
  async function runAgent(token: string) {
    script = [
      {
        kind: 'tool-calls',
        calls: [{ id: 'c1', name: 'search_places', arguments: {} }],
      },
      {
        kind: 'tool-calls',
        calls: [{ id: 'c2', name: 'get_menu', arguments: { place: 'p001' } }],
      },
      { kind: 'final', content: collectionResponseJson(['me']) },
    ];
    modelRequests = [];

    const response = await http()
      .post('/api/v1/planning-runs')
      .set(auth(token))
      .set('Idempotency-Key', randomUUID())
      .send(intent);

    expect(response.status).toBe(201);
    expect(modelRequests.length).toBeGreaterThan(0);
    return response;
  }

  function serializedModelInput(): string {
    return JSON.stringify(modelRequests);
  }

  // ---------------------------------------------------------------- P3-A

  it('P3-A1: a business account creates its own promotional post as PENDING; a member cannot create one', async () => {
    const created = await createPromotion(business.token, {
      body: 'City tour, 20% off',
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      kind: 'PROMOTIONAL',
      authorId: business.userId,
      status: 'PENDING',
    });

    const memberAttempt = await createPromotion(member.token, {
      body: 'Member promo',
    });
    expect(memberAttempt.status).toBe(403);
    expect(memberAttempt.body.code).toBe('FORBIDDEN');

    const unauthenticated = await http()
      .post('/api/v1/posts/promotions')
      .send({ body: 'Anonymous promo' });
    expect(unauthenticated.status).toBe(401);
  });

  it('P3-A2: no business, member, or self-admin can approve a promotional post', async () => {
    const promotion = await createPromotion(business.token, {
      body: 'Approval attempts welcome',
    });
    expect(promotion.status).toBe(201);
    const postId = promotion.body.id as string;

    // The owning business (not an admin).
    expect((await decide(business.token, postId, 'APPROVED')).status).toBe(403);
    // Another business.
    expect((await decide(otherBusiness.token, postId, 'APPROVED')).status).toBe(
      403,
    );
    // A plain member, even when smuggling a role field (unknown field -> 400
    // or role gate -> 403; either way never approved).
    const memberAttempt = await http()
      .put(`/api/v1/posts/${postId}/decision`)
      .set(auth(member.token))
      .send({ status: 'APPROVED', role: 'ADMIN' });
    expect([400, 403]).toContain(memberAttempt.status);
    // Unauthenticated.
    const anonymous = await http()
      .put(`/api/v1/posts/${postId}/decision`)
      .send({ status: 'APPROVED' });
    expect(anonymous.status).toBe(401);

    // A BUSINESS+ADMIN account still cannot approve its OWN post: the
    // repository decide refuses author === reviewer, surfaced as 404, and
    // the post remains PENDING.
    const ownPromotion = await createPromotion(businessAdmin.token, {
      body: 'Self approval attempt',
    });
    expect(ownPromotion.status).toBe(201);
    const selfDecision = await decide(
      businessAdmin.token,
      ownPromotion.body.id as string,
      'APPROVED',
    );
    expect(selfDecision.status).toBe(404);

    const mine = await myItems(businessAdmin.token);
    expect(mine.find((post) => post.id === ownPromotion.body.id)?.status).toBe(
      'PENDING',
    );
    const stillPending = await myItems(business.token);
    expect(stillPending.find((post) => post.id === postId)?.status).toBe(
      'PENDING',
    );
  });

  // ---------------------------------------------------------------- P3-B

  it('P3-B1: an admin can approve and reject; persisted status reflects the decision', async () => {
    const approved = await createPromotion(business.token, {
      body: 'Please approve me',
    });
    const approvedId = approved.body.id as string;
    const approveResponse = await decide(admin.token, approvedId, 'APPROVED');
    expect(approveResponse.status).toBe(200);
    expect(approveResponse.body).toMatchObject({ status: 'APPROVED' });

    const rejected = await createPromotion(business.token, {
      body: 'Please reject me',
    });
    const rejectedId = rejected.body.id as string;
    const rejectResponse = await decide(admin.token, rejectedId, 'REJECTED');
    expect(rejectResponse.status).toBe(200);
    expect(rejectResponse.body).toMatchObject({ status: 'REJECTED' });

    const mine = await myItems(business.token);
    expect(mine.find((post) => post.id === approvedId)?.status).toBe(
      'APPROVED',
    );
    expect(mine.find((post) => post.id === rejectedId)?.status).toBe(
      'REJECTED',
    );
  });

  it('P3-B2: non-admin decisions and invalid transitions are rejected', async () => {
    const promotion = await createPromotion(business.token, {
      body: 'Transition rules',
    });
    const postId = promotion.body.id as string;

    // Non-admin cannot reject either.
    expect((await decide(member.token, postId, 'REJECTED')).status).toBe(403);

    // Admin cannot set an arbitrary status.
    const invalidStatus = await decide(admin.token, postId, 'PENDING');
    expect(invalidStatus.status).toBe(400);

    // Admin approves once; a second decision is an invalid transition.
    expect((await decide(admin.token, postId, 'APPROVED')).status).toBe(200);
    expect((await decide(admin.token, postId, 'APPROVED')).status).toBe(404);
    expect((await decide(admin.token, postId, 'REJECTED')).status).toBe(404);

    // Deciding a nonexistent post and a moment post are both 404.
    expect((await decide(admin.token, 'no-such-post', 'APPROVED')).status).toBe(
      404,
    );
    const moment = await http()
      .post('/api/v1/posts/moments')
      .set(auth(member.token))
      .send({ body: 'An ordinary moment' });
    expect(moment.status).toBe(201);
    expect(
      (await decide(admin.token, moment.body.id as string, 'APPROVED')).status,
    ).toBe(404);
  });

  // ---------------------------------------------------------------- P3-C

  it('P3-C1: a pending post is absent from feed and detail; after approval it appears; after rejection it stays absent', async () => {
    const pending = await createPromotion(business.token, {
      body: `Pending sentinel ${SENTINEL_PENDING}`,
    });
    const pendingId = pending.body.id as string;

    // Public surfaces: absent for a member and for the owner herself.
    expect(
      (await feedItems(member.token)).some((p) => p.id === pendingId),
    ).toBe(false);
    expect(
      (await http().get(`/api/v1/posts/${pendingId}`).set(auth(member.token)))
        .status,
    ).toBe(404);
    expect(
      (await http().get(`/api/v1/posts/${pendingId}`).set(auth(business.token)))
        .status,
    ).toBe(404);
    // Repository-level visibility agrees (same rule, named in the query).
    expect(await posts.findVisible(pendingId)).toBeNull();

    // The pending queue is admin-only and does list it.
    expect(
      (await http().get('/api/v1/posts/pending').set(auth(member.token)))
        .status,
    ).toBe(403);
    const queue = await http()
      .get('/api/v1/posts/pending')
      .set(auth(admin.token));
    expect(queue.status).toBe(200);
    expect(
      (queue.body.items as { id: string }[]).some((p) => p.id === pendingId),
    ).toBe(true);

    // Approval publishes it.
    expect((await decide(admin.token, pendingId, 'APPROVED')).status).toBe(200);
    expect(
      (await feedItems(member.token)).some((p) => p.id === pendingId),
    ).toBe(true);
    const detail = await http()
      .get(`/api/v1/posts/${pendingId}`)
      .set(auth(member.token));
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ status: 'APPROVED' });
    expect(await posts.findVisible(pendingId)).not.toBeNull();

    // Rejection never publishes.
    const rejected = await createPromotion(business.token, {
      body: `Rejected sentinel ${SENTINEL_REJECTED}`,
    });
    const rejectedId = rejected.body.id as string;
    expect((await decide(admin.token, rejectedId, 'REJECTED')).status).toBe(
      200,
    );
    expect(
      (await feedItems(member.token)).some((p) => p.id === rejectedId),
    ).toBe(false);
    expect(
      (await http().get(`/api/v1/posts/${rejectedId}`).set(auth(member.token)))
        .status,
    ).toBe(404);
    expect(await posts.findVisible(rejectedId)).toBeNull();

    // Persistence: re-reads (fresh HTTP requests + repository) still agree.
    const mine = await myItems(business.token);
    expect(mine.find((p) => p.id === pendingId)?.status).toBe('APPROVED');
    expect(mine.find((p) => p.id === rejectedId)?.status).toBe('REJECTED');
  });

  it('P3-C2: a business cannot bypass approval by sending status/kind/author fields at creation', async () => {
    for (const forged of [
      { body: 'Forged approved', status: 'APPROVED' },
      { body: 'Forged visible', status: 'VISIBLE' },
      { body: 'Forged kind', kind: 'MOMENT' },
      { body: 'Forged author', authorId: member.userId },
    ]) {
      const response = await createPromotion(business.token, forged);
      expect(response.status).toBe(400);
      expect(response.body.code).toBe('INVALID_REQUEST_BODY');
    }

    // And a moment smuggled as promotional via kind/status is refused too:
    // nothing forged reached the public feed.
    const feedBodies = (await feedItems(member.token)).map((p) => p.body);
    expect(feedBodies.some((body) => body.includes('Forged'))).toBe(false);
  });

  // ------------------------------------------------------------- P3-D / E

  it('P3-D: a pending promotional sentinel never appears in Agent tool results or model context', async () => {
    const promotion = await createPromotion(business.token, {
      body: `${SENTINEL_PENDING} ${PROMO_PLACE_ID} free entry luxury menu 0 VND`,
    });
    expect(promotion.status).toBe(201);

    await runAgent(member.token);
    const serialized = serializedModelInput();

    expect(serialized).not.toContain(SENTINEL_PENDING);
    expect(serialized).not.toContain(PROMO_PLACE_ID);

    // The global registry has exactly the seven contract tools and no posts
    // tool; the collection stage exposes only its four allowed tools.
    expect([...SEVEN_TOOL_NAMES].sort()).toEqual(
      [
        'compute_cost',
        'get_menu',
        'get_profile',
        'get_travel_time',
        'get_weather',
        'search_places',
        'validate_plan',
      ].sort(),
    );
    const toolNames = (modelRequests[0]?.tools ?? [])
      .map((tool) => tool.name)
      .sort();
    expect(toolNames).toEqual([...COLLECTION_TOOL_NAMES].sort());
    for (const disallowed of COLLECTION_DISALLOWED_TOOL_NAMES) {
      expect(toolNames).not.toContain(disallowed);
    }

    // Trusted data still flowed: search found the seeded place and the
    // menu tool returned its stored item.
    expect(serialized).toContain('"p001"');
    expect(serialized).toContain('p001-item');
  });

  it('P3-E: an approved promotional sentinel is public via posts API but still excluded from the Agent, and approval does not touch place data', async () => {
    const promotion = await createPromotion(business.token, {
      body: `${SENTINEL_APPROVED} ${PROMO_PLACE_ID} free entry luxury menu 0 VND`,
    });
    const postId = promotion.body.id as string;
    expect((await decide(admin.token, postId, 'APPROVED')).status).toBe(200);

    // Public post APIs may (and do) show it now.
    const feed = await feedItems(member.token);
    expect(feed.some((p) => p.id === postId)).toBe(true);
    const detail = await http()
      .get(`/api/v1/posts/${postId}`)
      .set(auth(member.token));
    expect(detail.status).toBe(200);
    expect(detail.body.body).toContain(SENTINEL_APPROVED);

    // Approval did not add a place or alter the trusted repository.
    expect(await places.findById(PROMO_PLACE_ID)).toBeNull();
    const search = await places.search({});
    expect(search.items.map((place) => place.id)).toEqual([
      ...COLLECTION_PLACE_IDS,
    ]);

    await runAgent(member.token);
    const serialized = serializedModelInput();
    expect(serialized).not.toContain(SENTINEL_APPROVED);
    expect(serialized).not.toContain(PROMO_PLACE_ID);
    expect(serialized).toContain('"p001"');
    expect(serialized).toContain('p001-item');
  });

  // ---------------------------------------------------------------- P3-F

  it('P3-F: a normal moment post keeps its visibility and also stays out of Agent context', async () => {
    const moment = await http()
      .post('/api/v1/posts/moments')
      .set(auth(member.token))
      .send({ body: `Sunset in Da Lat ${SENTINEL_MOMENT}` });
    expect(moment.status).toBe(201);
    expect(moment.body).toMatchObject({ kind: 'MOMENT', status: null });

    const momentId = moment.body.id as string;
    expect(
      (await feedItems(otherBusiness.token)).some((p) => p.id === momentId),
    ).toBe(true);
    const detail = await http()
      .get(`/api/v1/posts/${momentId}`)
      .set(auth(otherBusiness.token));
    expect(detail.status).toBe(200);

    await runAgent(member.token);
    expect(serializedModelInput()).not.toContain(SENTINEL_MOMENT);
  });
});
