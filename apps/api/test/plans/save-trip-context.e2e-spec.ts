import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import { createTestApp } from '../support/create-test-app.js';
import { createTestRuleSources, testPlace } from '../support/rule-sources.js';
import { InMemoryStore } from '../../src/plans/repositories/in-memory/in-memory.store.js';
import { InMemoryGroupStore } from '../../src/groups/in-memory-group.store.js';
import { GROUP_STORE } from '../../src/groups/group.store.js';
import type { PlanRuleSources } from '../../src/plans/domain/plan-validator.js';
import type { PlanTripContext } from '../../src/plans/domain/plan.js';

/**
 * B-01 at Save: the plan's own trip context reaches the M6 rules.
 *
 * A revision stores stops only. The requested date, hours window and starting
 * point are persisted with the plan, so Save can check the requested window
 * (V2) and the first travel leg (V3) against the trip the plan was made for.
 * The forecast (V5) is anchored on the Save date: `save-weather.e2e-spec.ts`.
 * Everything runs through the real Save endpoint and the real
 * `DefaultPlanValidator`; only the lookups are fixtures.
 */
describe('POST /api/v1/plans/:planId/save — the persisted trip context', () => {
  let app: INestApplication;
  let store: InMemoryStore;
  let groups: InMemoryGroupStore;

  const DATE = '2026-12-14'; // a Monday

  /** One 09:00-10:00 stop on `DATE` at `p1`, paid by the owner. */
  const schedule = () => ({
    days: [
      {
        date: DATE,
        stops: [
          {
            placeId: 'p1',
            startAt: `${DATE}T09:00:00+07:00`,
            endAt: `${DATE}T10:00:00+07:00`,
            selectedItems: [
              { itemId: 'm1', quantity: 1, memberIds: ['owner-user'] },
            ],
          },
        ],
      },
    ],
  });

  /**
   * A fresh plan (its own ids, ETag and Idempotency-Key) so each case is an
   * independent Save, never a replay of an earlier publication.
   */
  async function save(options: {
    content?: ReturnType<typeof schedule>;
    trip?: PlanTripContext;
    cap?: number | null;
    sources?: Partial<Parameters<typeof createTestRuleSources>[0]>;
  }) {
    app = await createTestApp({
      ruleSources: createTestRuleSources({
        places: [
          testPlace('p1', {
            menuItems: [
              {
                itemId: 'm1',
                placeId: 'p1',
                name: 'Ticket',
                kind: 'ticket',
                priceVnd: 100_000,
              },
            ],
          }),
        ],
        ...options.sources,
      }) as PlanRuleSources,
    });

    store = app.get(InMemoryStore);
    groups = app.get<InMemoryGroupStore>(GROUP_STORE);

    const suffix = randomUUID().slice(0, 8);
    const planId = randomUUID();
    const groupId = randomUUID();
    const revision = {
      id: randomUUID(),
      planId,
      revisionNumber: 2,
      etag: `"revision-${suffix}"`,
      createdAt: new Date('2026-12-13T10:00:00.000Z'),
    };

    store.plans.set(planId, {
      id: planId,
      ownerId: 'owner-user',
      groupId,
      currentRevisionId: revision.id,
      currentRevisionNumber: revision.revisionNumber,
      status: 'draft',
      ...(options.trip === undefined ? {} : { trip: options.trip }),
    });
    store.revisions.set(revision.id, {
      ...revision,
      content: (options.content ?? schedule()) as never,
    });

    groups.seedGroup(groupId, {
      totalBudgetVnd: 5_000_000,
      ownerId: 'owner-user',
    });
    groups.seedMember(groupId, {
      userId: 'owner-user',
      role: 'owner',
      spendingCapVnd: options.cap === undefined ? 2_000_000 : options.cap,
    });
    store.itemPrices.set(JSON.stringify(['p1', 'm1']), {
      placeId: 'p1',
      itemId: 'm1',
      unitPriceVnd: 100_000,
    });

    return request(app.getHttpServer())
      .post(`/api/v1/plans/${planId}/save`)
      .set('Authorization', 'Bearer owner-token')
      .set('Idempotency-Key', `key-${suffix}`)
      .set('If-Match', revision.etag)
      .set('Content-Type', 'application/json');
  }

  afterEach(async () => {
    await app.close();
  });

  it('CTX-SAVE-01: without a trip context the first leg is not claimed', async () => {
    // The documented "unchecked is honest" case: no persisted window, so the
    // leg from the starting point is simply not checked, and the plan saves.
    const response = await save({});

    expect(response.status).toBe(201);
    expect(store.publications.size).toBe(1);
  });

  it('CTX-SAVE-02: the persisted starting point and hours reach V3', async () => {
    // The stop starts 09:00. From 08:30 the gap is 30 min, while the route
    // needs 45: only the persisted starting point and hours can produce this.
    const response = await save({
      trip: {
        date: DATE,
        hoursFrom: '08:30',
        hoursTo: '17:00',
        startingPoint: 'p1',
      },
      sources: { travelMinutes: () => 45 },
    });

    expect(response.status).toBe(422);
    expect(response.body.code).toBe('PLAN_VALIDATION_FAILED');
    expect(response.body.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'TRAVEL_TIME' }),
      ]),
    );
    expect(store.publications.size).toBe(0);
  });

  it('CTX-SAVE-03: a starting point with an unknown route is rejected (V3)', async () => {
    const response = await save({
      trip: {
        date: DATE,
        hoursFrom: '08:00',
        hoursTo: '17:00',
        startingPoint: 'start-unknown',
      },
      sources: {
        travelMinutes: (from) => (from === 'start-unknown' ? null : 10),
      },
    });

    expect(response.status).toBe(422);
    expect(response.body.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'TRAVEL_TIME' }),
      ]),
    );
  });

  it('CTX-SAVE-04: a rainy trip date inside the forecast is rejected (V5)', async () => {
    const response = await save({
      trip: {
        date: DATE,
        hoursFrom: '08:00',
        hoursTo: '17:00',
        startingPoint: 'p1',
      },
      sources: {
        places: [
          testPlace('p1', {
            indoorOutdoor: 'outdoor',
            menuItems: [
              {
                itemId: 'm1',
                placeId: 'p1',
                name: 'Ticket',
                kind: 'ticket',
                priceVnd: 100_000,
              },
            ],
          }),
        ],
        rainAt: (_date, hour) => (hour === 9 ? 80 : 0),
      },
    });

    expect(response.status).toBe(422);
    expect(response.body.violations).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'RAIN' })]),
    );
  });

  it('CTX-SAVE-05: Save enforces the current cap, not a planning snapshot', async () => {
    // The cap is now below what the revision spends, so Save refuses it even
    // though the plan's own context is complete and valid.
    const response = await save({ cap: 50_000 });

    expect(response.status).toBe(422);
    expect(response.body.code).toBe('BUDGET_EXCEEDED');
    expect(store.publications.size).toBe(0);
  });

  const tripOn = (date: string): PlanTripContext => ({
    date,
    hoursFrom: '08:00',
    hoursTo: '17:00',
    startingPoint: 'p1',
  });

  it('CTX-SAVE-06: a schedule on the trip date is saved', async () => {
    const response = await save({ trip: tripOn(DATE) });

    expect(response.status).toBe(201);
    expect(store.publications.size).toBe(1);
  });

  it.each(['2026-12-13', '2026-12-15'])(
    'CTX-SAVE-07: a schedule moved off the trip date %s is rejected',
    async (tripDate) => {
      const response = await save({ trip: tripOn(tripDate) });

      expect(response.status).toBe(422);
      expect(response.body.code).toBe('PLAN_VALIDATION_FAILED');
      expect(response.body.violations).toEqual([
        expect.objectContaining({
          code: 'OUTSIDE_REQUEST',
          path: 'days[0].stops[0]',
        }),
      ]);
      expect(store.publications.size).toBe(0);
    },
  );

  it('CTX-SAVE-08: an extra day outside the trip date is rejected by itself', async () => {
    const next = '2026-12-15';
    const first = schedule().days[0]!;
    const second = {
      date: next,
      stops: first.stops.map((stop) => ({
        ...stop,
        startAt: `${next}T09:00:00+07:00`,
        endAt: `${next}T10:00:00+07:00`,
      })),
    };
    const response = await save({
      trip: tripOn(DATE),
      content: { days: [first, second] },
    });

    expect(response.status).toBe(422);
    expect(response.body.violations).toEqual([
      expect.objectContaining({
        code: 'OUTSIDE_REQUEST',
        path: 'days[1].stops[0]',
      }),
    ]);
    expect(store.publications.size).toBe(0);
  });
});
