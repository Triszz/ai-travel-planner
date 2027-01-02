import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type {
  CandidateItemRepository,
  CandidateShortlistRepository,
} from '../../src/candidate-workflow/repositories/repository.interfaces.js';
import {
  CANDIDATE_ITEM_REPOSITORY,
  CANDIDATE_SHORTLIST_REPOSITORY,
} from '../../src/candidate-workflow/repositories/repository.tokens.js';
import { GROUP_STORE } from '../../src/groups/group.store.js';
import type { InMemoryGroupStore } from '../../src/groups/in-memory-group.store.js';
import { InMemoryStore } from '../../src/plans/repositories/in-memory/in-memory.store.js';
import { createTestApp } from '../support/create-test-app.js';
import { createTestRuleSources, testPlace } from '../support/rule-sources.js';

/**
 * Acceptance tests for F5 Confirmation 1 over HTTP. Persistence is in memory:
 * these prove the API behaviour, not PostgreSQL row locking.
 */

const groupId = '660e8400-e29b-41d4-a716-446655440000';
const runA = '11111111-1111-4111-8111-111111111111';
const runB = '22222222-2222-4222-8222-222222222222';
const missingRun = '33333333-3333-4333-8333-333333333333';

const schedule = {
  days: [
    {
      date: '2026-12-20',
      stops: [
        {
          placeId: 'place-001',
          startAt: '2026-12-20T08:00:00+07:00',
          endAt: '2026-12-20T09:30:00+07:00',
          selectedItems: [
            { itemId: 'item-001', quantity: 1, memberIds: ['owner-user'] },
          ],
        },
      ],
    },
  ],
};

describe('F5 Confirmation 1 over HTTP', () => {
  let app: INestApplication;
  let store: InMemoryStore;
  let groups: InMemoryGroupStore;
  let shortlists: CandidateShortlistRepository;
  let items: CandidateItemRepository;

  beforeEach(async () => {
    app = await createTestApp({
      ruleSources: createTestRuleSources({
        places: [
          testPlace('place-001', {
            menuItems: [
              {
                itemId: 'item-001',
                placeId: 'place-001',
                name: 'Ticket',
                kind: 'ticket',
                priceVnd: 100_000,
              },
            ],
          }),
        ],
      }),
    });
    store = app.get(InMemoryStore);
    groups = app.get<InMemoryGroupStore>(GROUP_STORE, { strict: false });
    shortlists = app.get<CandidateShortlistRepository>(
      CANDIDATE_SHORTLIST_REPOSITORY,
      { strict: false },
    );
    items = app.get<CandidateItemRepository>(CANDIDATE_ITEM_REPOSITORY, {
      strict: false,
    });

    groups.seedGroup(groupId, {
      totalBudgetVnd: 5_000_000,
      ownerId: 'owner-user',
    });
    groups.seedMember(groupId, { userId: 'owner-user', role: 'owner' });
    groups.seedMember(groupId, { userId: 'member-user' });
    store.itemPrices.set(JSON.stringify(['place-001', 'item-001']), {
      placeId: 'place-001',
      itemId: 'item-001',
      unitPriceVnd: 100_000,
    });
  });

  afterEach(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());
  const url = (runId: string) => `/api/v1/planning-runs/${runId}/shortlist`;

  async function seed(
    runId: string,
    options: {
      status?: string;
      count?: number;
      scores?: Record<string, unknown>;
    } = {},
  ) {
    const shortlist = await shortlists.create({
      runId,
      ownerId: 'owner-user',
      groupId,
      status: options.status ?? 'READY',
      stage: 'COLLECTION',
    });
    return items.createMany(
      Array.from({ length: options.count ?? 9 }, (_, index) => ({
        shortlistId: shortlist.id,
        placeId: `place-${String(index + 1).padStart(3, '0')}`,
        ordinal: index + 1,
        scores: options.scores ?? { me: 8, m1: 6 },
        reasoning: { me: 'Quiet cafe.', m1: 'Near the centre.' },
        provenance: {},
      })),
    );
  }

  async function etagOf(runId: string): Promise<string> {
    const res = await http()
      .get(url(runId))
      .set('Authorization', 'Bearer owner-token');
    expect(res.status).toBe(200);
    return res.headers.etag as string;
  }

  function confirm(
    runId: string,
    options: {
      token?: string | null;
      etag?: string | null;
      key?: string | null;
      body?: object;
    },
  ) {
    const req = http().post(`${url(runId)}/confirm`);
    const token = options.token === undefined ? 'owner-token' : options.token;
    const key = options.key === undefined ? 'key-1' : options.key;
    if (token !== null) req.set('Authorization', `Bearer ${token}`);
    if (options.etag != null) req.set('If-Match', options.etag);
    if (key !== null) req.set('Idempotency-Key', key);
    return req.send(options.body ?? {});
  }

  function patch(runId: string, etag: string, operations: unknown) {
    return http()
      .patch(url(runId))
      .set('Authorization', 'Bearer owner-token')
      .set('If-Match', etag)
      .send({ operations });
  }

  async function expectReady(runId: string) {
    const row = await shortlists.findByRunId(runId);
    expect(row).toMatchObject({
      status: 'READY',
      confirmedAt: null,
      confirmedBy: null,
    });
  }

  it('confirms once, and the confirmed shortlist authorizes POST /plans', async () => {
    await seed(runA);
    const etag = await etagOf(runA);

    const res = await confirm(runA, { etag });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      runId: runA,
      status: 'CONFIRMED',
      version: 2,
    });
    expect(res.headers.etag).toBe(res.body.etag);
    expect(res.headers.etag).not.toBe(etag);
    expect(res.headers['idempotency-replayed']).toBeUndefined();
    expect(await etagOf(runA)).toBe(res.headers.etag);
    expect(await shortlists.findByRunId(runA)).toMatchObject({
      status: 'CONFIRMED',
      confirmedBy: 'owner-user',
      confirmedAt: expect.any(Date),
    });
    expect(store.plans.size).toBe(0);

    const opened = await http()
      .post('/api/v1/request-lifecycle/opened')
      .set('Authorization', 'Bearer owner-token')
      .send({ mode: 'agent', groupId });
    const plan = await http()
      .post('/api/v1/plans')
      .set('Authorization', 'Bearer owner-token')
      .send({
        schedule,
        groupId,
        mode: 'agent',
        requestId: opened.body.requestId,
        shortlistRunId: runA,
      });
    expect(plan.status).toBe(201);
    expect(store.plans.get(plan.body.planId)?.shortlistRunId).toBe(runA);
  });

  it('requires authentication', async () => {
    await seed(runA);
    const res = await confirm(runA, { token: null, etag: await etagOf(runA) });
    expect(res.status).toBe(401);
    await expectReady(runA);
  });

  it('answers the same 404 for a missing run, a non-owner and a former member', async () => {
    await seed(runA);
    const etag = await etagOf(runA);

    const missing = await confirm(missingRun, { etag });
    const member = await confirm(runA, { token: 'member-token', etag });
    await groups.setMemberStatus(groupId, 'owner-user', 'inactive');
    const former = await confirm(runA, { etag });

    for (const res of [missing, member, former]) {
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('SHORTLIST_NOT_FOUND');
      expect(res.body.detail).toBe(missing.body.detail);
    }
    await expectReady(runA);
  });

  it.each([
    ['missing If-Match', { etag: null }, 428, 'PRECONDITION_REQUIRED'],
    ['weak If-Match', { etag: 'W/"shortlist-x"' }, 400, 'INVALID_IF_MATCH'],
    ['wildcard If-Match', { etag: '*' }, 400, 'INVALID_IF_MATCH'],
    ['missing key', { key: null }, 400, 'INVALID_IDEMPOTENCY_KEY'],
    ['long key', { key: 'k'.repeat(129) }, 400, 'INVALID_IDEMPOTENCY_KEY'],
    [
      'client confirmation metadata',
      { body: { confirmedBy: 'owner-user' } },
      400,
      'UNKNOWN_FIELD',
    ],
    ['array body', { body: [] }, 400, 'INVALID_REQUEST_BODY'],
  ])('rejects %s', async (_name, options, status, code) => {
    await seed(runA);
    const res = await confirm(runA, { etag: await etagOf(runA), ...options });
    expect(res.status).toBe(status);
    expect(res.body.code).toBe(code);
    await expectReady(runA);
  });

  it('rejects a malformed run id', async () => {
    await seed(runA);
    const res = await confirm('not-a-uuid', { etag: await etagOf(runA) });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_RUN_ID');
  });

  it('rejects a stale ETag after an edit and returns the current one', async () => {
    const [first] = await seed(runA);
    const stale = await etagOf(runA);
    const edited = await patch(runA, stale, [
      { candidateId: first!.candidateId, action: 'pin' },
    ]);
    expect(edited.status).toBe(200);

    const res = await confirm(runA, { etag: stale });

    expect(res.status).toBe(412);
    expect(res.body.code).toBe('SHORTLIST_VERSION_CONFLICT');
    expect(res.headers.etag).toBe(edited.headers.etag);
    await expectReady(runA);
  });

  it('refuses 7 selected candidates, then recomputes with the same key', async () => {
    const rows = await seed(runA, { count: 8 });
    const candidateId = rows[0]!.candidateId;
    const removed = await patch(runA, await etagOf(runA), [
      { candidateId, action: 'remove' },
    ]);

    const refused = await confirm(runA, { etag: removed.headers.etag });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('SHORTLIST_INVALID');
    await expectReady(runA);

    const restored = await patch(runA, removed.headers.etag as string, [
      { candidateId, action: 'restore' },
    ]);
    const accepted = await confirm(runA, { etag: restored.headers.etag });
    expect(accepted.status).toBe(200);
    expect(accepted.headers['idempotency-replayed']).toBeUndefined();
  });

  it.each([
    ['a missing member', { me: 8 }],
    ['an unknown member', { me: 8, m1: 6, m2: 5 }],
    ['an out-of-range score', { me: 8, m1: 11 }],
  ])('refuses scores with %s', async (_name, scores) => {
    await seed(runA, { scores });
    const res = await confirm(runA, { etag: await etagOf(runA) });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('SHORTLIST_INVALID');
    await expectReady(runA);
  });

  it('refuses a shortlist that is not READY', async () => {
    await seed(runA, { status: 'COLLECTING' });
    const res = await confirm(runA, { etag: await etagOf(runA) });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SHORTLIST_STATE_CONFLICT');
  });

  it('replays the stored response for the same key and request', async () => {
    await seed(runA);
    const etag = await etagOf(runA);
    const first = await confirm(runA, { etag });
    const replay = await confirm(runA, { etag });

    expect(replay.status).toBe(200);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.headers.etag).toBe(first.headers.etag);
    expect(replay.body).toEqual(first.body);
    expect((await shortlists.findByRunId(runA))?.version).toBe(2);
  });

  it('refuses the same key for another run', async () => {
    await seed(runA);
    await seed(runB);
    await confirm(runA, { etag: await etagOf(runA) });

    const res = await confirm(runB, { etag: await etagOf(runB) });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    await expectReady(runB);
  });

  it('is terminal: another key is refused and edits are closed', async () => {
    const rows = await seed(runA);
    const etag = await etagOf(runA);
    const confirmed = await confirm(runA, { etag });

    const again = await confirm(runA, { etag, key: 'key-2' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('SHORTLIST_ALREADY_CONFIRMED');

    const edit = await patch(runA, confirmed.headers.etag as string, [
      { candidateId: rows[0]!.candidateId, action: 'remove' },
    ]);
    expect(edit.status).toBe(409);
    expect(edit.body.code).toBe('SHORTLIST_STATE_CONFLICT');
  });

  it('confirms once under concurrent requests', async () => {
    await seed(runA);
    await seed(runB);
    const [etagA, etagB] = [await etagOf(runA), await etagOf(runB)];

    const sameKey = await Promise.all([
      confirm(runA, { etag: etagA, key: 'same' }),
      confirm(runA, { etag: etagA, key: 'same' }),
    ]);
    expect(sameKey.map((res) => res.status)).toEqual([200, 200]);
    expect(
      sameKey.filter((res) => res.headers['idempotency-replayed'] === 'true'),
    ).toHaveLength(1);

    const otherKeys = await Promise.all([
      confirm(runB, { etag: etagB, key: 'left' }),
      confirm(runB, { etag: etagB, key: 'right' }),
    ]);
    expect(otherKeys.map((res) => res.status).sort()).toEqual([200, 409]);
    expect((await shortlists.findByRunId(runA))?.version).toBe(2);
    expect((await shortlists.findByRunId(runB))?.version).toBe(2);
  });

  it('applies no operation when one of them is invalid', async () => {
    const rows = await seed(runA);
    const etag = await etagOf(runA);
    const res = await patch(runA, etag, [
      { candidateId: rows[0]!.candidateId, action: 'remove' },
      { candidateId: missingRun, action: 'remove' },
    ]);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_SHORTLIST_OPERATION');
    expect(await etagOf(runA)).toBe(etag);
    expect(
      (await items.findByCandidateId(rows[0]!.candidateId))?.selection,
    ).toBe(true);
  });
});
