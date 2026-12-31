import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp } from '../support/create-test-app.js';
import { createTestRuleSources, testPlace } from '../support/rule-sources.js';
import { InMemoryStore } from '../../src/plans/repositories/in-memory/in-memory.store.js';
import { InMemoryGroupStore } from '../../src/groups/in-memory-group.store.js';
import { GROUP_STORE } from '../../src/groups/group.store.js';
import type { CandidateShortlistRecord } from '../../src/candidate-workflow/persistence.types.js';

/**
 * Acceptance tests for P-F5-1: shortlist-to-plan binding over HTTP and
 * confirmation provenance invariants in persistence.
 */

const groupId = '660e8400-e29b-41d4-a716-446655440000';
const otherGroupId = '770e8400-e29b-41d4-a716-446655440001';
const runA = '11111111-1111-4111-8111-111111111111';
const runB = '22222222-2222-4222-8222-222222222222';
const missingRunId = '33333333-3333-4333-8333-333333333333';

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

function makeShortlist(
  overrides: Partial<CandidateShortlistRecord> = {},
): CandidateShortlistRecord {
  const now = new Date('2026-12-31T00:00:00.000Z');

  return {
    id: 'shortlist-001',
    runId: runA,
    ownerId: 'owner-user',
    groupId,
    status: 'CONFIRMED',
    stage: null,
    attempt: 1,
    version: 2,
    confirmedAt: now,
    confirmedBy: 'owner-user',
    expiresAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('shortlist binding over HTTP (P-F5-1)', () => {
  let app: INestApplication;
  let store: InMemoryStore;
  let groups: InMemoryGroupStore;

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
    groups = app.get<InMemoryGroupStore>(GROUP_STORE);

    groups.seedGroup(groupId, {
      totalBudgetVnd: 5_000_000,
      ownerId: 'owner-user',
    });
    groups.seedMember(groupId, {
      userId: 'owner-user',
      role: 'owner',
      spendingCapVnd: 2_000_000,
    });
    groups.seedMember(groupId, {
      userId: 'member-user',
      role: 'member',
      spendingCapVnd: 2_000_000,
    });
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

  async function openRequest(mode: 'agent' | 'manual' = 'agent') {
    const res = await http()
      .post('/api/v1/request-lifecycle/opened')
      .set('Authorization', 'Bearer owner-token')
      .send({ mode, groupId });

    expect(res.status).toBe(201);

    return res.body.requestId as string;
  }

  it('P-F5-1-API-01: confirmed shortlist creates bound plan', async () => {
    const requestId = await openRequest('agent');
    store.candidateShortlists.set(runA, makeShortlist({ runId: runA }));

    const created = await http()
      .post('/api/v1/plans')
      .set('Authorization', 'Bearer owner-token')
      .send({
        schedule,
        groupId,
        mode: 'agent',
        requestId,
        shortlistRunId: runA,
      });

    expect(created.status).toBe(201);
    expect(store.plans.get(created.body.planId)?.shortlistRunId).toBe(runA);

    // Retry with the same requestId returns the existing request-lifecycle rejection.
    const retry = await http()
      .post('/api/v1/plans')
      .set('Authorization', 'Bearer owner-token')
      .send({
        schedule,
        groupId,
        mode: 'agent',
        requestId,
        shortlistRunId: runA,
      });

    expect(retry.status).toBe(400);
    expect(retry.body.code).toBe('INVALID_REQUEST_LIFECYCLE');
  });

  it.each(['READY', 'COLLECTING'])(
    'P-F5-1-API-02: unconfirmed shortlist (%s) returns 409 SHORTLIST_NOT_CONFIRMED',
    async (status) => {
      const requestId = await openRequest('agent');
      store.candidateShortlists.set(
        runA,
        makeShortlist({
          runId: runA,
          status,
          confirmedAt: null,
          confirmedBy: null,
        }),
      );

      const res = await http()
        .post('/api/v1/plans')
        .set('Authorization', 'Bearer owner-token')
        .send({
          schedule,
          groupId,
          mode: 'agent',
          requestId,
          shortlistRunId: runA,
        });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('SHORTLIST_NOT_CONFIRMED');
      expect(store.plans.size).toBe(0);
    },
  );

  it('P-F5-1-API-03: missing shortlist returns 404 SHORTLIST_NOT_FOUND', async () => {
    const requestId = await openRequest('agent');

    const res = await http()
      .post('/api/v1/plans')
      .set('Authorization', 'Bearer owner-token')
      .send({
        schedule,
        groupId,
        mode: 'agent',
        requestId,
        shortlistRunId: missingRunId,
      });

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('SHORTLIST_NOT_FOUND');
    expect(store.plans.size).toBe(0);
  });

  it('P-F5-1-API-04: owner/group mismatch returns uniform 404 SHORTLIST_NOT_FOUND', async () => {
    const reqOwner = await openRequest('agent');
    store.candidateShortlists.set(
      runA,
      makeShortlist({
        runId: runA,
        ownerId: 'member-user',
        confirmedBy: 'member-user',
      }),
    );

    const foreignOwner = await http()
      .post('/api/v1/plans')
      .set('Authorization', 'Bearer owner-token')
      .send({
        schedule,
        groupId,
        mode: 'agent',
        requestId: reqOwner,
        shortlistRunId: runA,
      });

    expect(foreignOwner.status).toBe(404);
    expect(foreignOwner.body.code).toBe('SHORTLIST_NOT_FOUND');

    const reqGroup = await openRequest('agent');
    store.candidateShortlists.set(
      runB,
      makeShortlist({
        id: 'shortlist-002',
        runId: runB,
        groupId: otherGroupId,
      }),
    );

    const wrongGroup = await http()
      .post('/api/v1/plans')
      .set('Authorization', 'Bearer owner-token')
      .send({
        schedule,
        groupId,
        mode: 'agent',
        requestId: reqGroup,
        shortlistRunId: runB,
      });

    expect(wrongGroup.status).toBe(404);
    expect(wrongGroup.body.code).toBe('SHORTLIST_NOT_FOUND');
    expect(store.plans.size).toBe(0);
  });

  it('P-F5-1-API-05: manual mode cannot provide shortlistRunId', async () => {
    const requestId = await openRequest('manual');
    store.candidateShortlists.set(runA, makeShortlist({ runId: runA }));

    const res = await http()
      .post('/api/v1/plans')
      .set('Authorization', 'Bearer owner-token')
      .send({
        schedule,
        groupId,
        mode: 'manual',
        requestId,
        shortlistRunId: runA,
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_SHORTLIST_RUN_ID');
    expect(store.plans.size).toBe(0);
  });

  it('P-F5-1-API-06: malformed shortlistRunId returns 400 INVALID_SHORTLIST_RUN_ID', async () => {
    const requestId = await openRequest('agent');

    const res = await http()
      .post('/api/v1/plans')
      .set('Authorization', 'Bearer owner-token')
      .send({
        schedule,
        groupId,
        mode: 'agent',
        requestId,
        shortlistRunId: 'not-a-uuid',
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_SHORTLIST_RUN_ID');
    expect(store.plans.size).toBe(0);
  });

  it('P-F5-1-API-07: forged confirmedBy or null confirmedAt cannot authorize binding', async () => {
    const reqForgedBy = await openRequest('agent');
    store.candidateShortlists.set(
      runA,
      makeShortlist({
        runId: runA,
        status: 'CONFIRMED',
        confirmedBy: 'member-user',
        confirmedAt: new Date('2026-12-31T00:00:00.000Z'),
      }),
    );

    const forgedByRes = await http()
      .post('/api/v1/plans')
      .set('Authorization', 'Bearer owner-token')
      .send({
        schedule,
        groupId,
        mode: 'agent',
        requestId: reqForgedBy,
        shortlistRunId: runA,
      });

    expect(forgedByRes.status).toBe(409);
    expect(forgedByRes.body.code).toBe('SHORTLIST_NOT_CONFIRMED');

    const reqMissingAt = await openRequest('agent');
    store.candidateShortlists.set(
      runB,
      makeShortlist({
        id: 'shortlist-002',
        runId: runB,
        status: 'CONFIRMED',
        confirmedBy: 'owner-user',
        confirmedAt: null,
      }),
    );

    const missingAtRes = await http()
      .post('/api/v1/plans')
      .set('Authorization', 'Bearer owner-token')
      .send({
        schedule,
        groupId,
        mode: 'agent',
        requestId: reqMissingAt,
        shortlistRunId: runB,
      });

    expect(missingAtRes.status).toBe(409);
    expect(missingAtRes.body.code).toBe('SHORTLIST_NOT_CONFIRMED');
    expect(store.plans.size).toBe(0);
  });

  it('P-F5-1-API-08: create body cannot inject confirmation metadata', async () => {
    const requestId = await openRequest('agent');
    store.candidateShortlists.set(runA, makeShortlist({ runId: runA }));

    const res = await http()
      .post('/api/v1/plans')
      .set('Authorization', 'Bearer owner-token')
      .send({
        schedule,
        groupId,
        mode: 'agent',
        requestId,
        shortlistRunId: runA,
        confirmedBy: 'attacker-user',
        confirmedAt: '2026-12-31T00:00:00.000Z',
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('UNKNOWN_FIELD');
    expect(store.plans.size).toBe(0);
  });

  it('P-F5-1-API-09: edit cannot change shortlistRunId or inject confirmation metadata', async () => {
    const requestId = await openRequest('agent');
    store.candidateShortlists.set(runA, makeShortlist({ runId: runA }));

    const created = await http()
      .post('/api/v1/plans')
      .set('Authorization', 'Bearer owner-token')
      .send({
        schedule,
        groupId,
        mode: 'agent',
        requestId,
        shortlistRunId: runA,
      });

    expect(created.status).toBe(201);
    const planId = created.body.planId as string;
    const etag = created.headers.etag as string;

    const patchWithRunId = await http()
      .patch(`/api/v1/plans/${planId}`)
      .set('Authorization', 'Bearer owner-token')
      .set('If-Match', etag)
      .send({
        schedule,
        shortlistRunId: runB,
        confirmedBy: 'attacker-user',
      });

    expect(patchWithRunId.status).toBe(400);
    expect(patchWithRunId.body.code).toBe('UNKNOWN_FIELD');
    expect(store.plans.get(planId)?.shortlistRunId).toBe(runA);

    const validPatch = await http()
      .patch(`/api/v1/plans/${planId}`)
      .set('Authorization', 'Bearer owner-token')
      .set('If-Match', etag)
      .send({ schedule });

    expect(validPatch.status).toBe(200);
    expect(store.plans.get(planId)?.shortlistRunId).toBe(runA);
  });

  it('P-F5-1-API-10: legacy plans without shortlistRunId remain compatible', async () => {
    const created = await http()
      .post('/api/v1/plans')
      .set('Authorization', 'Bearer owner-token')
      .send({
        schedule,
        groupId,
      });

    expect(created.status).toBe(201);
    expect(store.plans.get(created.body.planId)?.shortlistRunId).toBeNull();
  });
});
