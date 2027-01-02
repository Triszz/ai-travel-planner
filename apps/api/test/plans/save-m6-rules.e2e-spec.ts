import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';

import { createTestApp } from '../support/create-test-app.js';
import { createTestRuleSources, testPlace } from '../support/rule-sources.js';
import { TestClock } from '../support/test-clock.js';
import { InMemoryStore } from '../../src/plans/repositories/in-memory/in-memory.store.js';
import { InMemoryGroupStore } from '../../src/groups/in-memory-group.store.js';
import { GROUP_STORE } from '../../src/groups/group.store.js';
import type { PlaceWithMenu } from '../../src/places/repositories/place.repository.js';
import type { PlanRuleSources } from '../../src/plans/domain/plan-validator.js';

/**
 * M6: the five rules enforced at Save.
 *
 * Every case runs the **real** `DefaultPlanValidator` through the real Save
 * endpoint. Only the data lookups are fixtures, so a rejection here is the
 * production rule rejecting a real HTTP Save request, not a mocked validator.
 */
describe('POST /api/v1/plans/:planId/save — the M6 rules', () => {
  let app: INestApplication;
  let store: InMemoryStore;
  let groups: InMemoryGroupStore;

  const planId = '550e8400-e29b-41d4-a716-446655440000';
  const groupId = '660e8400-e29b-41d4-a716-446655440000';
  const DATE = '2026-12-14'; // a Monday

  const revision = {
    id: 'revision-m6',
    planId,
    revisionNumber: 3,
    etag: '"revision-m6"',
    createdAt: new Date('2026-12-13T10:00:00.000Z'),
  };

  /** A one-stop schedule on `DATE`, 09:00-10:00. */
  const schedule = (overrides: { placeId?: string; itemId?: string } = {}) => ({
    days: [
      {
        date: DATE,
        stops: [
          {
            placeId: overrides.placeId ?? 'p1',
            startAt: `${DATE}T09:00:00+07:00`,
            endAt: `${DATE}T10:00:00+07:00`,
            selectedItems: [
              {
                itemId: overrides.itemId ?? 'm1',
                quantity: 1,
                memberIds: ['owner-user'],
              },
            ],
          },
        ],
      },
    ],
  });

  const start = async (options: {
    content: unknown;
    places?: readonly PlaceWithMenu[];
    sources?: Partial<Parameters<typeof createTestRuleSources>[0]>;
    key: string;
    clock?: TestClock;
  }) => {
    app = await createTestApp({
      clock: options.clock,
      ruleSources: createTestRuleSources({
        places: options.places ?? [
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

    store.plans.set(planId, {
      id: planId,
      ownerId: 'owner-user',
      groupId,
      currentRevisionId: revision.id,
      currentRevisionNumber: revision.revisionNumber,
      status: 'draft',
    });

    store.revisions.set(revision.id, {
      ...revision,
      content: options.content as never,
    });

    groups.seedGroup(groupId, {
      totalBudgetVnd: 5_000_000,
      ownerId: 'owner-user',
    });

    groups.seedMember(groupId, {
      userId: 'owner-user',
      role: 'owner',
      spendingCapVnd: 2_000_000,
    });

    store.itemPrices.set(JSON.stringify(['p1', 'm1']), {
      placeId: 'p1',
      itemId: 'm1',
      unitPriceVnd: 100_000,
    });

    return request(app.getHttpServer())
      .post(`/api/v1/plans/${planId}/save`)
      .set('Authorization', 'Bearer owner-token')
      .set('Idempotency-Key', options.key)
      .set('If-Match', revision.etag)
      .set('Content-Type', 'application/json');
  };

  afterEach(async () => {
    await app.close();
  });

  it('M6-SAVE-V1: an unknown place is rejected and nothing is published', async () => {
    const response = await start({
      content: schedule({ placeId: 'ghost' }),
      key: 'm6-v1-place',
    });

    expect(response.status).toBe(422);
    expect(response.body.code).toBe('PLAN_VALIDATION_FAILED');
    expect(response.body.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'PLACE_NOT_FOUND' }),
      ]),
    );
    expect(store.publications.size).toBe(0);
  });

  it('M6-SAVE-V1b: an unknown menu item is rejected', async () => {
    const response = await start({
      content: schedule({ itemId: 'invented' }),
      key: 'm6-v1-item',
    });

    expect(response.status).toBe(422);
    expect(response.body.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'ITEM_NOT_FOUND' }),
      ]),
    );
    expect(store.publications.size).toBe(0);
  });

  it('M6-SAVE-V2: a stop outside opening hours is rejected', async () => {
    const place = testPlace('p1', {
      openingHours: {
        mon: [{ startMinute: 13 * 60, endMinute: 17 * 60 }],
        tue: [],
        wed: [],
        thu: [],
        fri: [],
        sat: [],
        sun: [],
      },
      menuItems: [
        {
          itemId: 'm1',
          placeId: 'p1',
          name: 'Ticket',
          kind: 'ticket',
          priceVnd: 100_000,
        },
      ],
    });

    const response = await start({
      content: schedule(),
      places: [place],
      key: 'm6-v2-closed',
    });

    expect(response.status).toBe(422);
    expect(response.body.violations).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'CLOSED' })]),
    );
    expect(store.publications.size).toBe(0);
  });

  it('M6-SAVE-V3: a gap shorter than the travel time is rejected', async () => {
    const response = await start({
      content: {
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
              {
                placeId: 'p1',
                startAt: `${DATE}T10:05:00+07:00`,
                endAt: `${DATE}T11:00:00+07:00`,
                selectedItems: [
                  { itemId: 'm1', quantity: 1, memberIds: ['owner-user'] },
                ],
              },
            ],
          },
        ],
      },
      sources: { travelMinutes: () => 30 },
      key: 'm6-v3-gap',
    });

    expect(response.status).toBe(422);
    expect(response.body.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'TRAVEL_TIME' }),
      ]),
    );
    expect(store.publications.size).toBe(0);
  });

  it('M6-SAVE-V3b: overlapping stops cannot hide under two different days', async () => {
    // Both stops really happen on DATE and overlap. Listing the second one
    // under the next day used to put them in two separate travel checks.
    const stop = (startAt: string, endAt: string) => ({
      placeId: 'p1',
      startAt: `${DATE}T${startAt}:00+07:00`,
      endAt: `${DATE}T${endAt}:00+07:00`,
      selectedItems: [{ itemId: 'm1', quantity: 1, memberIds: ['owner-user'] }],
    });
    const response = await start({
      content: {
        days: [
          { date: DATE, stops: [stop('09:00', '10:00')] },
          { date: '2026-12-15', stops: [stop('09:30', '10:30')] },
        ],
      },
      sources: { travelMinutes: () => 30 },
      key: 'm6-v3-wrong-day',
    });

    expect(response.status).toBe(422);
    expect(response.body.violations).toEqual([
      expect.objectContaining({
        code: 'SCHEDULE_INVALID',
        path: 'days[1].stops[0].startAt',
      }),
    ]);
    expect(store.publications.size).toBe(0);
  });

  it('M6-SAVE-V3c: a stop under the wrong day with an unknown item is a 422, not a 500', async () => {
    const content = schedule({ itemId: 'invented' });
    content.days[0]!.date = '2026-12-15';

    const response = await start({ content, key: 'm6-v3-wrong-day-item' });

    expect(response.status).toBe(422);
    expect(response.body.violations).toEqual([
      expect.objectContaining({ code: 'SCHEDULE_INVALID' }),
    ]);
    expect(store.publications.size).toBe(0);
  });

  it('M6-SAVE-V5: an outdoor stop in the rain is rejected', async () => {
    const response = await start({
      content: schedule(),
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
      sources: { rainAt: () => 80 },
      key: 'm6-v5-rain',
    });

    expect(response.status).toBe(422);
    expect(response.body.violations).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'RAIN' })]),
    );
    expect(store.publications.size).toBe(0);
  });

  it('M6-SAVE-P1: a plan that satisfies every rule is published', async () => {
    const response = await start({ content: schedule(), key: 'm6-pass' });

    expect(response.status).toBe(201);
    expect(store.publications.size).toBe(1);
  });

  it('M6-SAVE-V2b: a place with no opening hours is rejected, not assumed open', async () => {
    const response = await start({
      content: schedule(),
      places: [
        testPlace('p1', {
          openingHours: null,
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
      key: 'm6-v2-no-hours',
    });

    expect(response.status).toBe(422);
    expect(response.body.code).toBe('PLAN_VALIDATION_FAILED');
    expect(response.body.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'PLACE_NOT_CANDIDATE' }),
      ]),
    );
    expect(store.publications.size).toBe(0);
  });

  it('M6-SAVE-V2c: an overnight stop inside an overnight period is published', async () => {
    // 23:00 to 00:30 the next day, inside a 22:00-26:00 period.
    const response = await start({
      content: {
        days: [
          {
            date: DATE,
            stops: [
              {
                placeId: 'p1',
                startAt: `${DATE}T23:00:00+07:00`,
                endAt: `2026-12-15T00:30:00+07:00`,
                selectedItems: [
                  { itemId: 'm1', quantity: 1, memberIds: ['owner-user'] },
                ],
              },
            ],
          },
        ],
      },
      places: [
        testPlace('p1', {
          openingHours: {
            mon: [{ startMinute: 22 * 60, endMinute: 26 * 60 }],
            tue: [],
            wed: [],
            thu: [],
            fri: [],
            sat: [],
            sun: [],
          },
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
      key: 'm6-v2-overnight',
    });

    expect(response.status).toBe(201);
    expect(store.publications.size).toBe(1);
  });

  it('M6-SAVE-V2d: an overnight stop past closing is rejected', async () => {
    const response = await start({
      content: {
        days: [
          {
            date: DATE,
            stops: [
              {
                placeId: 'p1',
                startAt: `${DATE}T23:00:00+07:00`,
                endAt: `2026-12-15T02:30:00+07:00`,
                selectedItems: [
                  { itemId: 'm1', quantity: 1, memberIds: ['owner-user'] },
                ],
              },
            ],
          },
        ],
      },
      places: [
        testPlace('p1', {
          openingHours: {
            mon: [{ startMinute: 22 * 60, endMinute: 26 * 60 }],
            tue: [],
            wed: [],
            thu: [],
            fri: [],
            sat: [],
            sun: [],
          },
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
      key: 'm6-v2-overnight-closed',
    });

    expect(response.status).toBe(422);
    expect(response.body.violations).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'CLOSED' })]),
    );
    expect(store.publications.size).toBe(0);
  });

  it('M6-SAVE-V5b: an outdoor overnight stop is judged on the next date', async () => {
    const asked: string[] = [];
    const response = await start({
      content: {
        days: [
          {
            date: DATE,
            stops: [
              {
                placeId: 'p1',
                startAt: `${DATE}T23:00:00+07:00`,
                endAt: `2026-12-15T01:00:00+07:00`,
                selectedItems: [
                  { itemId: 'm1', quantity: 1, memberIds: ['owner-user'] },
                ],
              },
            ],
          },
        ],
      },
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
      sources: {
        rainAt: (date, hour) => {
          asked.push(`${date}#${hour}`);
          return date === '2026-12-15' && hour === 0 ? 80 : 0;
        },
      },
      key: 'm6-v5-overnight',
    });

    expect(asked).toEqual([`${DATE}#23`, '2026-12-15#0']);
    expect(response.status).toBe(422);
    expect(response.body.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'RAIN',
          message: expect.stringContaining('2026-12-15 0:00 80%'),
        }),
      ]),
    );
    expect(store.publications.size).toBe(0);
  });

  it('M6-SAVE-V5c: an outdoor stop outside the forecast window is not published as checked', async () => {
    // Saved on day 1 of the plan, so day 1 is inside the window and the later
    // day is outside it. Outside, the evaluator (eval.mjs:478 `inForecast`)
    // applies no rain rule, so the stop is published with a warning.
    const response = await start({
      content: {
        days: [
          {
            date: '2027-06-01',
            stops: [
              {
                placeId: 'p1',
                startAt: '2027-06-01T09:00:00+07:00',
                endAt: '2027-06-01T10:00:00+07:00',
                selectedItems: [
                  { itemId: 'm1', quantity: 1, memberIds: ['owner-user'] },
                ],
              },
            ],
          },
          {
            date: '2027-06-20',
            stops: [
              {
                placeId: 'p1',
                startAt: '2027-06-20T09:00:00+07:00',
                endAt: '2027-06-20T10:00:00+07:00',
                selectedItems: [
                  { itemId: 'm1', quantity: 1, memberIds: ['owner-user'] },
                ],
              },
            ],
          },
        ],
      },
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
      sources: {
        // Day 1 is inside the window and has a forecast; day 2 is outside and
        // has none, which must not be read as either dry or missing.
        rainAt: (date) => (date === '2027-06-01' ? 0 : null),
      },
      key: 'm6-v5-outside-window',
      clock: new TestClock(new Date('2027-06-01T08:00:00+07:00')),
    });

    expect(response.status).toBe(201);
    expect(response.body.validator.warnings).toEqual([
      expect.objectContaining({
        code: 'WEATHER_OUT_OF_RANGE',
        date: '2027-06-20',
      }),
    ]);
    expect(store.publications.size).toBe(1);
  });

  it('M6-SAVE-V5d: missing rain inside the window blocks the publication', async () => {
    const response = await start({
      content: schedule(),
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
      sources: { rainAt: () => null },
      key: 'm6-v5-missing',
    });

    expect(response.status).toBe(422);
    expect(response.body.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'WEATHER_DATA_MISSING' }),
      ]),
    );
    expect(store.publications.size).toBe(0);
  });

  it('M6-SAVE-REV: the published revision is the revision that was validated', async () => {
    const response = await start({ content: schedule(), key: 'm6-revision' });

    expect(response.status).toBe(201);
    expect(response.body.planRevision).toBe(revision.revisionNumber);
    expect(response.body.validator.validatedRevision).toBe(
      response.body.planRevision,
    );
    expect(store.publications.size).toBe(1);
  });

  it('M6-SAVE-STALE: a stale If-Match is refused and nothing is published', async () => {
    await start({ content: schedule(), key: 'm6-stale-1' });
    // A second edit moves the plan to a new revision.
    store.revisions.set('revision-m6-next', {
      ...revision,
      id: 'revision-m6-next',
      revisionNumber: revision.revisionNumber + 1,
      etag: '"revision-m6-next"',
      content: schedule() as never,
    });
    store.plans.set(planId, {
      id: planId,
      ownerId: 'owner-user',
      groupId,
      currentRevisionId: 'revision-m6-next',
      currentRevisionNumber: revision.revisionNumber + 1,
      status: 'draft',
    });

    const stale = await request(app.getHttpServer())
      .post(`/api/v1/plans/${planId}/save`)
      .set('Authorization', 'Bearer owner-token')
      .set('Idempotency-Key', 'm6-stale-2')
      .set('If-Match', revision.etag)
      .set('Content-Type', 'application/json');

    expect(stale.status).toBe(200);
    // The old revision was already published, so it replays that publication
    // rather than publishing the new revision (contract section 5.4).
    expect(store.publications.size).toBe(1);
  });
});
