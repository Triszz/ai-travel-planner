import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { GROUP_STORE } from '../../src/groups/group.store.js';
import type { InMemoryGroupStore } from '../../src/groups/in-memory-group.store.js';
import { InMemoryStore } from '../../src/plans/repositories/in-memory/in-memory.store.js';
import {
  isForecastable,
  type WeatherDayResult,
  type WeatherProvider,
  type WeatherQuery,
} from '../../src/weather/weather-provider.js';
import { createTestApp } from '../support/create-test-app.js';
import { createTestRuleSources, testPlace } from '../support/rule-sources.js';

/**
 * Save against the shared weather provider (contract section 17).
 *
 * The endpoint, the validator and the rules are the real ones. Only the
 * provider's answer and the clock are controlled.
 */
describe('POST /api/v1/plans/:planId/save - the forecast at Save time', () => {
  const DATE = '2026-12-14';
  const planId = '550e8400-e29b-41d4-a716-446655440000';
  const groupId = '660e8400-e29b-41d4-a716-446655440000';
  const etag = '"revision-weather"';

  let app: INestApplication;
  let store: InMemoryStore;
  let now: Date;
  let queries: WeatherQuery[];
  let answer: (date: string) => WeatherDayResult;

  const rain = (percent: number | null) => (date: string) => ({
    outcome: 'AVAILABLE' as const,
    date,
    rain: Array.from({ length: 24 }, () => percent),
    retrievedAt: '2026-12-14T00:00:00.000Z',
  });
  const fails =
    (outcome: 'DATA_MISSING' | 'PROVIDER_ERROR') => (date: string) => ({
      outcome,
      date,
    });

  const provider: WeatherProvider = {
    source: 'test-provider',
    day: async (query) => {
      queries.push(query);
      return isForecastable(query)
        ? answer(query.date)
        : { outcome: 'OUT_OF_RANGE', date: query.date };
    },
  };

  async function start(indoorOutdoor: 'indoor' | 'outdoor' = 'outdoor') {
    const { findPlace, travelMinutes } = createTestRuleSources({
      places: [
        testPlace('p1', {
          indoorOutdoor,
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
    });
    app = await createTestApp({
      ruleSources: { findPlace, travelMinutes, weather: provider },
      clock: { now: () => now },
    });
    store = app.get(InMemoryStore);

    store.plans.set(planId, {
      id: planId,
      ownerId: 'owner-user',
      groupId,
      currentRevisionId: 'revision-weather',
      currentRevisionNumber: 2,
      status: 'draft',
      trip: {
        date: DATE,
        hoursFrom: '08:00',
        hoursTo: '17:00',
        startingPoint: 'p1',
      },
    });
    store.revisions.set('revision-weather', {
      id: 'revision-weather',
      planId,
      revisionNumber: 2,
      etag,
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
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
            ],
          },
        ],
      },
    });
    store.itemPrices.set(JSON.stringify(['p1', 'm1']), {
      placeId: 'p1',
      itemId: 'm1',
      unitPriceVnd: 100_000,
    });

    const groups = app.get<InMemoryGroupStore>(GROUP_STORE);
    groups.seedGroup(groupId, {
      totalBudgetVnd: 5_000_000,
      ownerId: 'owner-user',
    });
    groups.seedMember(groupId, {
      userId: 'owner-user',
      role: 'owner',
      spendingCapVnd: 2_000_000,
    });
  }

  const save = (key = 'weather-1') =>
    request(app.getHttpServer())
      .post(`/api/v1/plans/${planId}/save`)
      .set('Authorization', 'Bearer owner-token')
      .set('Idempotency-Key', key)
      .set('If-Match', etag)
      .set('Content-Type', 'application/json');

  const codes = (body: { violations: { code: string }[] }) =>
    body.violations.map(({ code }) => code);

  beforeEach(() => {
    now = new Date(`${DATE}T08:00:00+07:00`);
    queries = [];
    answer = rain(0);
  });

  afterEach(async () => {
    await app.close();
  });

  it('asks for a fresh forecast on the Save date and records what it judged', async () => {
    now = new Date('2026-12-10T08:00:00+07:00');
    answer = rain(60);
    await start();
    const res = await save();

    expect(res.status).toBe(201);
    expect(queries).toEqual([{ asOf: '2026-12-10', date: DATE, fresh: true }]);
    expect(res.body.validator).toMatchObject({
      warnings: [],
      weather: {
        asOf: '2026-12-10',
        evaluatedAt: expect.any(String),
        source: 'test-provider',
        days: [{ date: DATE, outcome: 'AVAILABLE' }],
      },
    });
  });

  it('refuses an outdoor stop above 60%', async () => {
    answer = rain(61);
    await start();
    const res = await save();

    expect(res.status).toBe(422);
    expect(codes(res.body)).toEqual(['RAIN']);
    expect(store.publications.size).toBe(0);
  });

  it('publishes day 8 with a warning and judges day 7, split at Vietnam midnight', async () => {
    answer = rain(90);
    // 23:59:59 on 7 December in Vietnam: the trip is day 8.
    now = new Date('2026-12-07T16:59:59Z');
    await start();
    const day8 = await save();

    expect(day8.status).toBe(201);
    expect(day8.body.validator.weather.days).toEqual([
      { date: DATE, outcome: 'OUT_OF_RANGE' },
    ]);
    expect(day8.body.validator.warnings).toEqual([
      expect.objectContaining({ code: 'WEATHER_OUT_OF_RANGE', date: DATE }),
    ]);
    expect(day8.body.validator.violations).toEqual([]);

    await app.close();
    now = new Date('2026-12-07T17:00:00Z');
    await start();
    const day7 = await save();

    expect(day7.status).toBe(422);
    expect(codes(day7.body)).toEqual(['RAIN']);
  });

  it.each([
    ['a missing day', fails('DATA_MISSING')],
    ['a missing hour', rain(null)],
  ])('refuses %s inside the window', async (_name, missing) => {
    answer = missing;
    await start();
    const res = await save();

    expect(res.status).toBe(422);
    expect(codes(res.body)).toContain('WEATHER_DATA_MISSING');
    expect(store.publications.size).toBe(0);
  });

  it('answers 503 on a provider failure and lets the same key succeed later', async () => {
    answer = fails('PROVIDER_ERROR');
    await start();
    const failed = await save();

    expect(failed.status).toBe(503);
    expect(failed.body.code).toBe('WEATHER_PROVIDER_UNAVAILABLE');
    expect(store.publications.size).toBe(0);

    answer = rain(0);
    const retried = await save();

    expect(retried.status).toBe(201);
    expect(retried.headers['idempotency-replayed']).toBeUndefined();
    expect(store.publications.size).toBe(1);
  });

  it('does not block an indoor plan on a provider failure, and records it', async () => {
    answer = fails('PROVIDER_ERROR');
    await start('indoor');
    const res = await save();

    expect(res.status).toBe(201);
    expect(res.body.validator.weather.days).toEqual([
      { date: DATE, outcome: 'PROVIDER_ERROR' },
    ]);
  });

  it('judges a new key with the new forecast and replays the old refusal', async () => {
    answer = rain(90);
    await start();
    expect((await save('wet')).status).toBe(422);

    answer = rain(10);
    expect((await save('wet')).status).toBe(422);
    expect(store.publications.size).toBe(0);
    expect((await save('dry')).status).toBe(201);
  });
});
