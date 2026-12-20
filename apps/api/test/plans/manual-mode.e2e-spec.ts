import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestApp } from '../support/create-test-app.js';
import { createTestRuleSources, testPlace } from '../support/rule-sources.js';
import { InMemoryStore } from '../../src/plans/repositories/in-memory/in-memory.store.js';
import { InMemoryGroupStore } from '../../src/groups/in-memory-group.store.js';
import { GROUP_STORE } from '../../src/groups/group.store.js';
import { AGENT_MODEL } from '../../src/agent/http/agent.module.js';
import type { ModelProvider } from '../../src/agent/port/model-provider.js';

/**
 * Manual Mode against the real API.
 *
 * Manual Mode has no endpoint of its own on purpose: a hand-built schedule is
 * an ordinary draft (`POST /plans`, `PATCH`) and Save publishes it after the
 * same `DefaultPlanValidator` and budget calculator have judged it. These
 * cases prove that, from the backend's side:
 *
 * - a manual schedule saves when it is valid,
 * - a manual schedule that the agent would also have rejected is rejected,
 * - a hand-built schedule cannot skip confirmation or the ETag,
 * - and no model is called on any of these paths.
 */
describe('manual mode reuses the draft and Save boundary', () => {
  let app: INestApplication;
  let store: InMemoryStore;
  let groups: InMemoryGroupStore;

  const groupId = '660e8400-e29b-41d4-a716-446655440000';

  // A schedule a user could build by hand: one day, two stops, in order.
  const manualSchedule = {
    days: [
      {
        date: '2026-12-21',
        stops: [
          {
            placeId: 'place-001',
            startAt: '2026-12-21T08:00:00+07:00',
            endAt: '2026-12-21T09:30:00+07:00',
            selectedItems: [
              { itemId: 'item-001', quantity: 1, memberIds: ['owner-user'] },
            ],
          },
          {
            placeId: 'place-002',
            startAt: '2026-12-21T10:00:00+07:00',
            endAt: '2026-12-21T11:00:00+07:00',
            selectedItems: [],
          },
        ],
      },
    ],
  };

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
          testPlace('place-002'),
        ],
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

    store.itemPrices.set(JSON.stringify(['place-001', 'item-001']), {
      placeId: 'place-001',
      itemId: 'item-001',
      unitPriceVnd: 100_000,
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  const createManualDraft = (body: Record<string, unknown> = {}) =>
    http()
      .post('/api/v1/plans')
      .set('Authorization', 'Bearer owner-token')
      .send({ schedule: manualSchedule, groupId, ...body });

  /** The manual edit step: a new revision, exactly like confirmation 1. */
  const editManualDraft = (planId: string, etag: string, schedule: unknown) =>
    http()
      .patch(`/api/v1/plans/${planId}`)
      .set('Authorization', 'Bearer owner-token')
      .set('If-Match', etag)
      .send({ schedule });

  const saveManualPlan = (planId: string, etag: string, key: string) =>
    http()
      .post(`/api/v1/plans/${planId}/save`)
      .set('Authorization', 'Bearer owner-token')
      .set('Idempotency-Key', key)
      .set('If-Match', etag)
      .set('Content-Type', 'application/json');

  it('MM-E2E-01: a valid manual schedule can be saved and published', async () => {
    const created = await createManualDraft();

    expect(created.status).toBe(201);

    const edited = await editManualDraft(
      created.body.planId,
      created.body.etag,
      manualSchedule,
    );

    expect(edited.status).toBe(200);

    const saved = await saveManualPlan(
      created.body.planId,
      edited.body.etag,
      'manual-save-1',
    );

    expect(saved.status).toBe(201);
    expect(saved.body.status).toBe('published');
    // The publication carries the backend's own cost, not one from the client.
    expect(saved.body.cost.groupTotal).toBe(100_000);
    expect(saved.body.validator.status).toBe('passed');
  });

  it('MM-E2E-02: an invalid manual schedule is rejected at Save, nothing is published', async () => {
    const created = await createManualDraft();

    // The same schedule with the second stop starting before the first ends:
    // a conflict the shared validator judges, not the browser.
    const conflicting = {
      days: [
        {
          date: '2026-12-21',
          stops: [
            {
              placeId: 'place-001',
              startAt: '2026-12-21T08:00:00+07:00',
              endAt: '2026-12-21T10:00:00+07:00',
              selectedItems: [],
            },
            {
              placeId: 'place-002',
              startAt: '2026-12-21T09:30:00+07:00',
              endAt: '2026-12-21T11:00:00+07:00',
              selectedItems: [],
            },
          ],
        },
      ],
    };

    const edited = await editManualDraft(
      created.body.planId,
      created.body.etag,
      conflicting,
    );

    expect(edited.status).toBe(200);

    const saved = await saveManualPlan(
      created.body.planId,
      edited.body.etag,
      'manual-save-conflict',
    );

    expect(saved.status).toBe(422);
    expect(saved.body.code).toBe('PLAN_VALIDATION_FAILED');
    expect(store.publications.size).toBe(0);
  });

  it('MM-E2E-03: a manual draft cannot be saved without the confirmation step', async () => {
    const created = await createManualDraft();

    const saved = await saveManualPlan(
      created.body.planId,
      created.body.etag,
      'manual-save-unconfirmed',
    );

    expect(saved.status).toBe(409);
    expect(saved.body.code).toBe('PLACES_NOT_CONFIRMED');
    expect(store.publications.size).toBe(0);
  });

  it('MM-E2E-04: a manual edit needs the current ETag', async () => {
    const created = await createManualDraft();

    const stale = await editManualDraft(
      created.body.planId,
      '"revision-stale"',
      manualSchedule,
    );

    expect(stale.status).toBe(412);
    expect(stale.body.code).toBe('PLAN_REVISION_CONFLICT');
  });

  it('MM-E2E-05: a repeated manual Save is idempotent', async () => {
    const created = await createManualDraft();
    const edited = await editManualDraft(
      created.body.planId,
      created.body.etag,
      manualSchedule,
    );

    const first = await saveManualPlan(
      created.body.planId,
      edited.body.etag,
      'manual-save-repeat',
    );
    const second = await saveManualPlan(
      created.body.planId,
      edited.body.etag,
      'manual-save-repeat',
    );

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.publicationId).toBe(first.body.publicationId);
    expect(store.publications.size).toBe(1);
  });

  it('MM-E2E-06: manual draft endpoints reject an unauthenticated caller', async () => {
    const response = await http()
      .post('/api/v1/plans')
      .send({ schedule: manualSchedule, groupId });

    expect(response.status).toBe(401);
  });

  it('MM-E2E-07: a manual draft of another user is the uniform 404', async () => {
    const created = await createManualDraft();

    const response = await http()
      .get(`/api/v1/plans/${created.body.planId}`)
      .set('Authorization', 'Bearer member-token');

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('PLAN_NOT_FOUND');
  });

  it('MM-E2E-08: no model is invoked by the manual create, edit or save path', async () => {
    const model = app.get<ModelProvider>(AGENT_MODEL);
    const complete = vi.spyOn(model, 'complete');

    const created = await createManualDraft();
    const edited = await editManualDraft(
      created.body.planId,
      created.body.etag,
      manualSchedule,
    );

    await saveManualPlan(
      created.body.planId,
      edited.body.etag,
      'manual-no-model',
    );

    expect(complete).not.toHaveBeenCalled();
  });
});
