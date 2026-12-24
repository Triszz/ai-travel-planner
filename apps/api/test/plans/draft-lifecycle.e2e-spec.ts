import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp } from '../support/create-test-app.js';
import { createTestRuleSources, testPlace } from '../support/rule-sources.js';
import { InMemoryStore } from '../../src/plans/repositories/in-memory/in-memory.store.js';
import { InMemoryGroupStore } from '../../src/groups/in-memory-group.store.js';
import { GROUP_STORE } from '../../src/groups/group.store.js';

/**
 * Contract: docs/contract/POST-plans-planId-save-contract.md (the Save phase)
 * and docs/DECISIONS.md (M5-A .. M5-C, 2026-12-13).
 *
 * M5 adds the draft lifecycle around Save:
 *
 * - POST   /api/v1/plans                      create a private draft
 * - GET    /api/v1/plans/:planId              read the draft (owner only)
 * - PATCH  /api/v1/plans/:planId              pin/remove or edit -> new revision
 * - GET    /api/v1/groups/:groupId/publications  published schedules
 */

const PLAN_NOT_FOUND = 'urn:ai-travel-planner:problems:plan-not-found';
const GROUP_NOT_FOUND = 'urn:ai-travel-planner:problems:group-not-found';

const groupId = '660e8400-e29b-41d4-a716-446655440000';

const schedule = {
  days: [
    {
      date: '2026-12-14',
      stops: [
        {
          placeId: 'place-001',
          startAt: '2026-12-14T08:00:00+07:00',
          endAt: '2026-12-14T09:30:00+07:00',
          selectedItems: [
            { itemId: 'item-001', quantity: 2, memberIds: ['owner-user'] },
          ],
        },
        {
          placeId: 'place-002',
          startAt: '2026-12-14T10:00:00+07:00',
          endAt: '2026-12-14T11:00:00+07:00',
          selectedItems: [
            { itemId: 'item-002', quantity: 1, memberIds: ['owner-user'] },
          ],
        },
      ],
    },
  ],
};

describe('plan draft lifecycle (M5)', () => {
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
          testPlace('place-002', {
            menuItems: [
              {
                itemId: 'item-002',
                placeId: 'place-002',
                name: 'Snack',
                kind: 'food',
                priceVnd: 50_000,
              },
            ],
          }),
        ],
        // Ten minutes between any two places, and no rain.
        travelMinutes: () => 10,
        rainAt: () => 0,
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
      spendingCapVnd: 1_000_000,
    });

    store.itemPrices.set(JSON.stringify(['place-001', 'item-001']), {
      placeId: 'place-001',
      itemId: 'item-001',
      unitPriceVnd: 100_000,
    });

    store.itemPrices.set(JSON.stringify(['place-002', 'item-002']), {
      placeId: 'place-002',
      itemId: 'item-002',
      unitPriceVnd: 50_000,
    });
  });

  afterEach(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  const createDraft = (
    token = 'owner-token',
    body: Record<string, unknown> = { schedule, groupId },
  ) =>
    http()
      .post('/api/v1/plans')
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  const getPlan = (planId: string, token = 'owner-token') =>
    http()
      .get(`/api/v1/plans/${planId}`)
      .set('Authorization', `Bearer ${token}`);

  const patchPlan = (
    planId: string,
    etag: string | null,
    body: Record<string, unknown>,
    token = 'owner-token',
  ) => {
    const call = http()
      .patch(`/api/v1/plans/${planId}`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);

    return etag === null ? call : call.set('If-Match', etag);
  };

  const savePlan = (planId: string, etag: string, key: string) =>
    http()
      .post(`/api/v1/plans/${planId}/save`)
      .set('Authorization', 'Bearer owner-token')
      .set('Idempotency-Key', key)
      .set('If-Match', etag)
      .set('Content-Type', 'application/json');

  const listPublications = (token = 'member-token') =>
    http()
      .get(`/api/v1/groups/${groupId}/publications`)
      .set('Authorization', `Bearer ${token}`);

  describe('POST /api/v1/plans', () => {
    it('D-01: creates a private draft with revision 1 and a strong ETag', async () => {
      const response = await createDraft();

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({
        planId: expect.any(String),
        groupId,
        status: 'draft',
        revision: 1,
        schedule,
      });
      expect(response.body.etag).toMatch(/^"[^"]+"$/);
      expect(response.headers.etag).toBe(response.body.etag);
      expect(response.headers.location).toBe(
        `/api/v1/plans/${response.body.planId}`,
      );

      const read = await getPlan(response.body.planId);

      expect(read.status).toBe(200);
      expect(read.body.schedule).toEqual(schedule);
      expect(read.headers.etag).toBe(response.body.etag);
    });

    it('D-02: rejects an unknown body field', async () => {
      const response = await createDraft('owner-token', {
        schedule,
        ownerId: 'someone-else',
      });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('UNKNOWN_FIELD');
    });

    it('D-03: rejects a schedule that does not match the schema', async () => {
      const response = await createDraft('owner-token', {
        schedule: { days: [] },
      });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('INVALID_SCHEDULE');
      expect(response.body.issues).toEqual(expect.any(Array));
    });

    it('D-04: a group the caller is not an active member of is a 404', async () => {
      const response = await createDraft('stranger-token', {
        schedule,
        groupId,
      });

      expect(response.status).toBe(404);
      expect(response.body.type).toBe(GROUP_NOT_FOUND);
    });

    it('D-05: the owner is taken from the session, never from the body', async () => {
      const created = await createDraft('member-token');

      expect(created.status).toBe(201);

      const read = await getPlan(created.body.planId, 'member-token');

      expect(read.status).toBe(200);

      // The plan belongs to the caller of the session, not to the owner token.
      const otherRead = await getPlan(created.body.planId, 'owner-token');

      expect(otherRead.status).toBe(404);
    });
  });

  describe('GET /api/v1/plans/:planId', () => {
    it('D-06: another group member cannot read the draft before Save', async () => {
      const created = await createDraft();

      const response = await getPlan(created.body.planId, 'member-token');

      expect(response.status).toBe(404);
      expect(response.headers['content-type']).toMatch(
        /application\/problem\+json/,
      );
      expect(response.body.type).toBe(PLAN_NOT_FOUND);
    });

    it('D-07: a stranger gets the same 404 as an unknown plan', async () => {
      const created = await createDraft();

      const stranger = await getPlan(created.body.planId, 'stranger-token');
      const unknown = await getPlan(
        '550e8400-e29b-41d4-a716-446655440000',
        'stranger-token',
      );

      expect(stranger.status).toBe(404);
      expect(stranger.body.type).toBe(unknown.body.type);
      expect(stranger.body.detail).toBe(unknown.body.detail);
    });

    it('D-08: a malformed plan id is a 400', async () => {
      const response = await getPlan('not-a-uuid');

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('INVALID_PLAN_ID');
    });

    it('D-09: returns the backend-computed cost preview for the current revision', async () => {
      const created = await createDraft();
      const response = await getPlan(created.body.planId);

      expect(response.status).toBe(200);
      expect(response.body.cost).toMatchObject({
        status: 'computed',
        currency: 'VND',
        // 100,000 x 2 + 50,000 x 1, charged to owner-user only.
        groupTotal: 250_000,
        groupBudget: 5_000_000,
        lowestMemberSpendingCap: 1_000_000,
        withinGroupBudget: true,
        withinMemberCaps: true,
        passed: true,
      });
    });

    it('D-10: reports an unavailable preview instead of failing the read', async () => {
      store.itemPrices.delete(JSON.stringify(['place-002', 'item-002']));

      const created = await createDraft();
      const response = await getPlan(created.body.planId);

      expect(response.status).toBe(200);
      expect(response.body.cost).toEqual({
        status: 'unavailable',
        reason: 'item-price-not-found',
      });
    });
  });

  describe('PATCH /api/v1/plans/:planId', () => {
    it('D-11: requires If-Match', async () => {
      const created = await createDraft();

      const response = await patchPlan(created.body.planId, null, {
        schedule,
      });

      expect(response.status).toBe(428);
      expect(response.body.code).toBe('PRECONDITION_REQUIRED');
    });

    it('D-12: a stale ETag is a 412 that names the current ETag', async () => {
      const created = await createDraft();

      const first = await patchPlan(created.body.planId, created.body.etag, {
        schedule,
      });

      expect(first.status).toBe(200);

      const stale = await patchPlan(created.body.planId, created.body.etag, {
        schedule,
      });

      expect(stale.status).toBe(412);
      expect(stale.body.type).toBe(
        'urn:ai-travel-planner:problems:plan-revision-conflict',
      );
      expect(stale.headers.etag).toBe(first.body.etag);
    });

    it('D-13: a non-owner cannot edit the draft', async () => {
      const created = await createDraft();

      const response = await patchPlan(
        created.body.planId,
        created.body.etag,
        { schedule },
        'member-token',
      );

      expect(response.status).toBe(404);
      expect(response.body.type).toBe(PLAN_NOT_FOUND);
    });

    it('D-14: every edit creates a new revision with a new ETag', async () => {
      const created = await createDraft();

      const edited = await patchPlan(created.body.planId, created.body.etag, {
        schedule,
      });

      expect(edited.status).toBe(200);
      expect(edited.body.revision).toBe(2);
      expect(edited.body.etag).not.toBe(created.body.etag);
      expect(edited.headers.etag).toBe(edited.body.etag);

      // The previous revision is history, not overwritten.
      expect(store.revisions.size).toBe(2);
    });

    it('D-16: two concurrent edits from one ETag cannot silently overwrite each other', async () => {
      const created = await createDraft();
      const read = await getPlan(created.body.planId);
      const etag = read.body.etag;

      // Both callers saw the same revision and both believe they are current.
      const [first, second] = await Promise.all([
        patchPlan(created.body.planId, etag, {
          schedule: {
            days: [{ date: '2026-12-14', stops: [schedule.days[0].stops[0]] }],
          },
        }),
        patchPlan(created.body.planId, etag, {
          schedule: {
            days: [{ date: '2026-12-14', stops: [schedule.days[0].stops[1]] }],
          },
        }),
      ]);

      const statuses = [first.status, second.status].sort(
        (left, right) => left - right,
      );
      // Exactly one wins; the other is a conflict, never a silent overwrite.
      expect(statuses).toEqual([200, 412]);

      const loser = first.status === 412 ? first : second;
      expect(loser.body.code).toBe('PLAN_REVISION_CONFLICT');

      // The loser left no revision behind and the winner's content survives.
      expect(store.revisions.size).toBe(2);
      const after = await getPlan(created.body.planId);
      expect(after.body.revision).toBe(2);
      expect(after.body.schedule.days[0].stops).toHaveLength(1);
    });

    it('D-15: removing a candidate removes it from the schedule', async () => {
      const created = await createDraft();
      const kept = schedule.days[0].stops[0];
      const removedPlace = schedule.days[0].stops[1].placeId;

      const edited = await patchPlan(created.body.planId, created.body.etag, {
        schedule: { days: [{ date: '2026-12-14', stops: [kept] }] },
      });

      expect(edited.status).toBe(200);

      const read = await getPlan(created.body.planId);
      const placeIds = read.body.schedule.days[0].stops.map(
        (stop: { placeId: string }) => stop.placeId,
      );

      expect(placeIds).toEqual([kept.placeId]);
      expect(placeIds).not.toContain(removedPlace);
    });

    it('D-16: pinning a candidate keeps it in the schedule', async () => {
      const created = await createDraft();

      // Confirmation 1 sends back exactly the places the user pinned.
      const pinned = schedule.days[0].stops.filter(
        (stop) => stop.placeId === 'place-002',
      );

      const edited = await patchPlan(created.body.planId, created.body.etag, {
        schedule: { days: [{ date: '2026-12-14', stops: pinned }] },
      });

      expect(edited.status).toBe(200);

      const read = await getPlan(created.body.planId);

      expect(read.body.schedule.days[0].stops).toHaveLength(1);
      expect(read.body.schedule.days[0].stops[0].placeId).toBe('place-002');
    });

    it('D-17: rejects an invalid schedule without creating a revision', async () => {
      const created = await createDraft();

      const response = await patchPlan(created.body.planId, created.body.etag, {
        schedule: { days: [{ date: 'yesterday', stops: [] }] },
      });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('INVALID_SCHEDULE');
      expect(store.revisions.size).toBe(1);
    });

    it('D-18: an archived plan cannot be edited', async () => {
      const created = await createDraft();

      const plan = store.plans.get(created.body.planId as string);

      expect(plan).toBeDefined();
      plan!.status = 'archived';

      const response = await patchPlan(created.body.planId, created.body.etag, {
        schedule,
      });

      expect(response.status).toBe(409);
      expect(response.body.code).toBe('PLAN_STATE_CONFLICT');
    });
  });

  describe('GET /api/v1/groups/:groupId/publications', () => {
    it('D-19: an active member sees the saved schedule after Save', async () => {
      const created = await createDraft();

      // Confirmation 1: the owner keeps the places as they are.
      const confirmed = await patchPlan(
        created.body.planId,
        created.body.etag,
        {
          schedule,
        },
      );

      expect(confirmed.status).toBe(200);

      const saved = await savePlan(
        created.body.planId,
        confirmed.body.etag,
        'draft-save-key',
      );

      expect(saved.status).toBe(201);

      const response = await listPublications('member-token');

      expect(response.status).toBe(200);
      expect(response.body.total).toBe(1);
      expect(response.body.items[0]).toMatchObject({
        publicationId: saved.body.publicationId,
        planId: created.body.planId,
        groupId,
      });
    });

    it('D-20: nothing is published before Save', async () => {
      await createDraft();

      const response = await listPublications();

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ items: [], total: 0 });
    });

    it('D-21: a non-member is answered with the uniform 404', async () => {
      const response = await listPublications('stranger-token');

      expect(response.status).toBe(404);
      expect(response.body.type).toBe(GROUP_NOT_FOUND);
    });
  });

  describe('Save on the edited revision', () => {
    it('D-22: Save validates the revision the user edited, not the original', async () => {
      const created = await createDraft();

      // The edit removes the second stop, so the published cost must be 200,000.
      const edited = await patchPlan(created.body.planId, created.body.etag, {
        schedule: {
          days: [{ date: '2026-12-14', stops: [schedule.days[0].stops[0]] }],
        },
      });

      expect(edited.status).toBe(200);

      const saved = await savePlan(
        created.body.planId,
        edited.body.etag,
        'edited-save-key',
      );

      expect(saved.status).toBe(201);
      expect(saved.body.planRevision).toBe(2);
      expect(saved.body.cost.groupTotal).toBe(200_000);
    });
  });

  describe('Confirmation 1 is enforced at Save', () => {
    it('G-01: a draft whose places the owner never confirmed cannot be saved', async () => {
      const created = await createDraft();

      const saved = await savePlan(
        created.body.planId,
        created.body.etag,
        'unconfirmed-save-key',
      );

      expect(saved.status).toBe(409);
      expect(saved.body.code).toBe('PLACES_NOT_CONFIRMED');

      const publications = await listPublications('owner-token');

      expect(publications.body.items).toEqual([]);
    });

    it('G-02: after confirmation 1 (a PATCH from the owner) Save succeeds', async () => {
      const created = await createDraft();

      const confirmed = await patchPlan(
        created.body.planId,
        created.body.etag,
        {
          schedule,
        },
      );

      expect(confirmed.status).toBe(200);

      const saved = await savePlan(
        created.body.planId,
        confirmed.body.etag,
        'confirmed-save-key',
      );

      expect(saved.status).toBe(201);
    });
  });
});
