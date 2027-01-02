import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AGENT_MODEL } from '../../src/agent/http/agent.module.js';
import type {
  ModelProvider,
  ModelResponse,
} from '../../src/agent/port/model-provider.js';
import {
  createCandidateWorkflowMemoryStore,
  InMemoryCandidateItemRepository,
  InMemoryCandidateShortlistRepository,
  InMemoryIdempotencyRepository,
  type CandidateWorkflowMemoryStore,
} from '../../src/candidate-workflow/repositories/in-memory/in-memory-candidate-workflow.repositories.js';
import {
  CANDIDATE_ITEM_REPOSITORY,
  CANDIDATE_SHORTLIST_REPOSITORY,
  IDEMPOTENCY_REPOSITORY,
} from '../../src/candidate-workflow/repositories/repository.tokens.js';
import { CLOCK } from '../../src/common/clock.js';
import { InMemoryPlaceRepository } from '../../src/places/repositories/in-memory/in-memory-place.repository.js';
import { PLACE_REPOSITORY } from '../../src/places/repositories/repository.tokens.js';
import { InMemoryPlanRevisionRepository } from '../../src/plans/repositories/in-memory/in-memory-plan-revision.repository.js';
import { InMemoryPlanRepository } from '../../src/plans/repositories/in-memory/in-memory-plan.repository.js';
import { InMemoryStore } from '../../src/plans/repositories/in-memory/in-memory.store.js';
import {
  PLAN_REPOSITORY,
  PLAN_REVISION_REPOSITORY,
} from '../../src/plans/repositories/repository.tokens.js';
import {
  WEATHER_PROVIDER,
  type WeatherProvider,
} from '../../src/weather/weather-provider.js';
import { createAuthTestApp } from '../support/create-auth-test-app.js';
import { MirroredShortlists } from '../support/create-test-app.js';
import { registerUser, type RegisteredUser } from '../support/register-user.js';
import { fixtureWeatherProvider } from '../support/weather.js';
import { testPlace } from '../support/rule-sources.js';

/**
 * Acceptance tests for F5 Stage 2 over HTTP: collect, confirm, schedule. Only
 * the model is fake; the F4 loop, rules and ledger logic are the real ones.
 * Persistence is in memory: atomicity is proven in the integration suite.
 */

const placeIds = Array.from(
  { length: 10 },
  (_, index) => `p${String(index + 1).padStart(3, '0')}`,
);
const selected = placeIds.slice(0, 9);

const plan = (placeId: string, date = '2026-12-14'): ModelResponse => ({
  kind: 'final',
  content: JSON.stringify({
    days: [
      {
        date,
        stops: [
          {
            placeId,
            startAt: `${date}T11:00:00+07:00`,
            endAt: `${date}T12:00:00+07:00`,
            selectedItems: [
              { itemId: `${placeId}-item`, quantity: 1, memberIds: ['me'] },
            ],
          },
        ],
      },
    ],
  }),
});

const collection = (call: number): ModelResponse =>
  call === 1
    ? {
        kind: 'tool-calls',
        calls: [{ id: 'call-1', name: 'search_places', arguments: {} }],
      }
    : {
        kind: 'final',
        content: JSON.stringify({
          candidates: selected.map((placeId) => ({
            placeId,
            scores: { me: 7 },
            reasoning: { me: 'An indoor museum in the centre.' },
          })),
        }),
      };

describe('F5 /api/v1/planning-runs/:runId/schedule', () => {
  let app: INestApplication;
  let close: () => Promise<void>;
  let store: CandidateWorkflowMemoryStore;
  let plans: InMemoryStore;
  let owner: RegisteredUser;
  let respond: (call: number) => ModelResponse | Promise<ModelResponse>;
  let modelCalls: number;
  let lastPrompt: string;
  let runId: string;
  let now: Date;
  let weather: WeatherProvider;

  beforeEach(async () => {
    now = new Date('2026-12-14T08:00:00+07:00');
    weather = fixtureWeatherProvider();
    modelCalls = 0;
    respond = collection;
    plans = new InMemoryStore();
    store = {
      ...createCandidateWorkflowMemoryStore(),
      shortlists: new MirroredShortlists(plans),
    };
    const model: ModelProvider = {
      id: 'fake-model',
      complete: async (input) => {
        lastPrompt = JSON.stringify(input);
        return respond(++modelCalls);
      },
    };
    const created = await createAuthTestApp({
      overrides: [
        { token: AGENT_MODEL, value: model },
        { token: CLOCK, value: { now: () => now } },
        {
          token: WEATHER_PROVIDER,
          value: {
            source: 'test',
            day: (query) => weather.day(query),
          } satisfies WeatherProvider,
        },
        {
          token: PLACE_REPOSITORY,
          value: new InMemoryPlaceRepository(
            placeIds.map((id) => testPlace(id)),
          ),
        },
        {
          token: CANDIDATE_SHORTLIST_REPOSITORY,
          value: new InMemoryCandidateShortlistRepository(store),
        },
        {
          token: CANDIDATE_ITEM_REPOSITORY,
          value: new InMemoryCandidateItemRepository(store),
        },
        {
          token: IDEMPOTENCY_REPOSITORY,
          value: new InMemoryIdempotencyRepository(store),
        },
        { token: PLAN_REPOSITORY, value: new InMemoryPlanRepository(plans) },
        {
          token: PLAN_REVISION_REPOSITORY,
          value: new InMemoryPlanRevisionRepository(plans),
        },
      ],
    });
    app = created.app;
    close = created.close;
    owner = await registerUser(app, 'ScheduleOwner');

    const shortlist = await request(app.getHttpServer())
      .post('/api/v1/planning-runs/shortlists')
      .set('Authorization', owner.bearer)
      .send({
        prompt: 'A museum day',
        date: '2026-12-14',
        hoursFrom: '09:00',
        hoursTo: '17:00',
        startingPoint: 'p001',
        amountVnd: 1_000_000,
      });
    expect(shortlist.status).toBe(201);
    runId = shortlist.body.runId;
    modelCalls = 0;
    respond = () => plan('p002');
  });

  afterEach(async () => {
    await close();
  });

  const url = () => `/api/v1/planning-runs/${runId}/schedule`;

  async function confirm() {
    const shortlistUrl = `/api/v1/planning-runs/${runId}/shortlist`;
    const current = await request(app.getHttpServer())
      .get(shortlistUrl)
      .set('Authorization', owner.bearer);
    const res = await request(app.getHttpServer())
      .post(`${shortlistUrl}/confirm`)
      .set('Authorization', owner.bearer)
      .set('If-Match', current.headers.etag as string)
      .set('Idempotency-Key', 'confirm-1')
      .send({});
    expect(res.status).toBe(200);
  }

  const generate = (
    key = 'schedule-1',
    body: object = {},
    bearer = owner.bearer,
  ) =>
    request(app.getHttpServer())
      .post(url())
      .set('Authorization', bearer)
      .set('Idempotency-Key', key)
      .send(body);

  const read = (bearer = owner.bearer) =>
    request(app.getHttpServer()).get(url()).set('Authorization', bearer);

  const status = () => [...store.shortlists.values()][0]?.status;

  it('creates one private plan bound to the confirmed shortlist', async () => {
    await confirm();
    const res = await generate();

    expect(res.status).toBe(201);
    expect(res.headers.etag).toBe(res.body.etag);
    expect(res.headers.location).toBe(`/api/v1/plans/${res.body.planId}`);
    expect(res.headers['idempotency-replayed']).toBeUndefined();
    expect(res.body).toMatchObject({
      status: 'draft',
      revision: 1,
      access: 'owner',
      // Collection's tool call is still counted: the budget is shared.
      budget: { toolCallsUsed: 1, repairRoundsUsed: 0 },
    });
    // Aliases are stored as user ids.
    expect(
      res.body.schedule.days[0].stops[0].selectedItems[0].memberIds,
    ).toEqual([owner.userId]);
    expect(plans.plans.get(res.body.planId)).toMatchObject({
      shortlistRunId: runId,
      trip: { date: '2026-12-14', hoursFrom: '09:00', startingPoint: 'p001' },
    });
    expect(status()).toBe('SCHEDULE_GENERATED');

    const saved = await read();
    expect(saved.status).toBe(200);
    expect(saved.headers.etag).toBe(res.headers.etag);
    expect(saved.body.planId).toBe(res.body.planId);
  });

  it('plans with the stored request and the selected candidates only', async () => {
    const items = [...store.items.values()];
    const removed = items.find((item) => item.placeId === 'p009')!;
    const current = await request(app.getHttpServer())
      .get(`/api/v1/planning-runs/${runId}/shortlist`)
      .set('Authorization', owner.bearer);
    await request(app.getHttpServer())
      .patch(`/api/v1/planning-runs/${runId}/shortlist`)
      .set('Authorization', owner.bearer)
      .set('If-Match', current.headers.etag as string)
      .send({
        operations: [{ candidateId: removed.candidateId, action: 'remove' }],
      })
      .expect(200);
    await confirm();
    await generate().expect(201);

    expect(lastPrompt).toContain('A museum day');
    expect(lastPrompt).toContain('p008-item (100000 VND)');
    expect(lastPrompt).not.toContain('p009');
  });

  it('replays the same key and refuses another one after success', async () => {
    await confirm();
    const first = await generate();
    const replay = await generate();
    const other = await generate('schedule-2');

    expect(replay.status).toBe(201);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.body.planId).toBe(first.body.planId);
    expect(other.status).toBe(409);
    expect(other.body.code).toBe('SCHEDULE_ALREADY_GENERATED');
    expect(modelCalls).toBe(1);
    expect(plans.plans.size).toBe(1);
  });

  it('refuses an unconfirmed shortlist before any model call', async () => {
    const res = await generate();

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SHORTLIST_NOT_CONFIRMED');
    expect(modelCalls).toBe(0);
    expect(store.idempotency.size).toBe(0);
  });

  it('rejects a place outside the shortlist, then retries with the same key', async () => {
    await confirm();
    respond = () => plan('p010');
    const failed = await generate();

    expect(failed.status).toBe(409);
    expect(failed.body.code).toBe('SCHEDULE_GENERATION_FAILED');
    expect(status()).toBe('SCHEDULE_FAILED');
    expect(plans.plans.size).toBe(0);
    expect((await read()).body.code).toBe('SCHEDULE_NOT_GENERATED');

    respond = () => plan('p002');
    const otherKey = await generate('schedule-2');
    expect(otherKey.body.code).toBe('SCHEDULE_GENERATION_FAILED');

    const retried = await generate();
    expect(retried.status).toBe(201);
    expect(retried.headers['idempotency-replayed']).toBeUndefined();
    expect([...store.shortlists.values()][0]?.attempt).toBe(2);
    expect(plans.plans.size).toBe(1);
  });

  it('reports a provider failure as 502 and stays retryable', async () => {
    await confirm();
    respond = () => ({ kind: 'error', message: 'UNAVAILABLE' });
    const failed = await generate();

    expect(failed.status).toBe(502);
    expect(failed.body.code).toBe('AGENT_RUN_FAILED');
    expect(status()).toBe('SCHEDULE_FAILED');
    expect(plans.plans.size).toBe(0);

    respond = () => plan('p002');
    await generate().expect(201);
  });

  it('lets one of two concurrent requests generate', async () => {
    await confirm();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let entered!: () => void;
    const running = new Promise<void>((resolve) => (entered = resolve));
    respond = async () => {
      entered();
      await gate;
      return plan('p002');
    };

    const first = generate().then((res) => res);
    await running;
    const sameKey = await generate();
    const otherKey = await generate('schedule-2');
    // The ordinary route must not slip a plan in while Stage 2 is running.
    const direct = await request(app.getHttpServer())
      .post('/api/v1/plans')
      .set('Authorization', owner.bearer)
      .send({
        schedule: JSON.parse((plan('p002') as { content: string }).content),
        shortlistRunId: runId,
        mode: 'agent',
      });
    release();

    for (const res of [sameKey, otherKey]) {
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('IDEMPOTENCY_REQUEST_IN_PROGRESS');
      expect(res.headers['retry-after']).toBe('1');
    }
    expect(direct.status).toBeGreaterThanOrEqual(400);
    expect((await first).status).toBe(201);
    expect(plans.plans.size).toBe(1);
  });

  it('recovers a crashed attempt once its lease has expired', async () => {
    await confirm();
    respond = () => plan('p010');
    await generate().expect(409);
    // What a process that died mid-run leaves behind.
    const row = [...store.shortlists.values()][0]!;
    store.shortlists.set(row.id, { ...row, status: 'SCHEDULE_GENERATING' });
    const [scope, record] = [...store.idempotency].find(([key]) =>
      key.includes('schedule-1'),
    )!;
    const crashed = { ...record, status: 'in-progress' };
    store.idempotency.set(scope, {
      ...crashed,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    respond = () => plan('p002');

    expect((await generate()).body.code).toBe(
      'IDEMPOTENCY_REQUEST_IN_PROGRESS',
    );
    store.idempotency.set(scope, { ...crashed, leaseExpiresAt: new Date(0) });
    await generate().expect(201);
    expect(plans.plans.size).toBe(1);
  });

  it('refuses a shortlist stored without its request', async () => {
    await confirm();
    const row = [...store.shortlists.values()][0]!;
    store.shortlists.set(row.id, { ...row, planningInput: null });
    const res = await generate();

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SHORTLIST_STATE_CONFLICT');
    expect(modelCalls).toBe(0);
    expect(status()).toBe('CONFIRMED');
  });

  describe('forecast anchor', () => {
    // data/weather.json has no entry for this date.
    const TRIP = '2027-01-20';

    beforeEach(async () => {
      await confirm();
      const row = [...store.shortlists.values()][0]!;
      store.shortlists.set(row.id, {
        ...row,
        planningInput: { ...row.planningInput!, date: TRIP },
      });
      respond = () => plan('p002', TRIP);
    });

    it('counts the 7 days from the Vietnam date of the attempt', async () => {
      // 23:59:59 on 13 January in Vietnam: the trip is day 8, so no forecast
      // exists yet and the rain rule does not apply.
      now = new Date('2027-01-13T16:59:59Z');
      const res = await generate().expect(201);
      const warnings = [
        expect.objectContaining({ code: 'WEATHER_OUT_OF_RANGE', date: TRIP }),
      ];

      expect(res.body.warnings).toEqual(warnings);
      // The replay reports the same warning, even once a forecast exists.
      now = new Date('2027-01-15T05:00:00Z');
      expect((await generate().expect(201)).body.warnings).toEqual(warnings);
    });

    it('refuses day 7 without weather data before any model call', async () => {
      // One second later it is 14 January in Vietnam: the trip is day 7.
      now = new Date('2027-01-13T17:00:00Z');
      const res = await generate();

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('SCHEDULE_GENERATION_FAILED');
      expect(modelCalls).toBe(0);
      expect(status()).toBe('SCHEDULE_FAILED');
      expect(plans.plans.size).toBe(0);
    });

    it('answers 503 on a weather outage and retries with the same key', async () => {
      now = new Date('2027-01-14T05:00:00Z');
      weather = {
        source: 'test',
        day: async ({ date }) => ({ outcome: 'PROVIDER_ERROR', date }),
      };
      const failed = await generate();

      expect(failed.status).toBe(503);
      expect(failed.body.code).toBe('WEATHER_PROVIDER_UNAVAILABLE');
      expect(modelCalls).toBe(0);
      expect(status()).toBe('SCHEDULE_FAILED');
      expect(plans.plans.size).toBe(0);

      weather = {
        source: 'test',
        day: async ({ date }) => ({
          outcome: 'AVAILABLE',
          date,
          rain: Array.from({ length: 24 }, () => 0),
          retrievedAt: now.toISOString(),
        }),
      };
      const retried = await generate();

      expect(retried.status).toBe(201);
      expect(retried.body.warnings).toEqual([]);
      expect(plans.plans.size).toBe(1);
    });

    it('refuses a trip date that has passed before any model call', async () => {
      now = new Date('2027-01-20T17:00:00Z');
      const res = await generate();

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('SHORTLIST_STATE_CONFLICT');
      expect(modelCalls).toBe(0);
      expect(status()).toBe('CONFIRMED');
      expect(store.idempotency.size).toBe(1);
    });

    it('still replays a generated schedule after the trip date', async () => {
      now = new Date('2027-01-10T05:00:00Z');
      const first = await generate().expect(201);
      now = new Date('2027-02-01T05:00:00Z');
      const replay = await generate().expect(201);

      expect(replay.headers['idempotency-replayed']).toBe('true');
      expect(replay.body.planId).toBe(first.body.planId);
    });
  });

  it('validates the request before any work', async () => {
    await confirm();
    const server = app.getHttpServer();

    expect((await generate('k', { schedule: {} })).body.code).toBe(
      'UNKNOWN_FIELD',
    );
    const noKey = await request(server)
      .post(url())
      .set('Authorization', owner.bearer)
      .send({});
    expect(noKey.body.code).toBe('INVALID_IDEMPOTENCY_KEY');
    const badId = await request(server)
      .get('/api/v1/planning-runs/nope/schedule')
      .set('Authorization', owner.bearer);
    expect(badId.body.code).toBe('INVALID_RUN_ID');
    expect((await request(server).post(url()).send({})).status).toBe(401);
    expect((await request(server).get(url())).status).toBe(401);
    expect(modelCalls).toBe(0);
  });

  it('hides the schedule from everyone but its owner', async () => {
    await confirm();
    await generate().expect(201);
    const stranger = await registerUser(app, 'Stranger');

    for (const res of [
      await read(stranger.bearer),
      await generate('schedule-1', {}, stranger.bearer),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('SHORTLIST_NOT_FOUND');
    }
  });
});
