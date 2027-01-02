import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AGENT_MODEL } from '../../src/agent/http/agent.module.js';
import type {
  ModelProvider,
  ModelResponse,
} from '../../src/agent/port/model-provider.js';
import { PrismaBudgetPersistenceRepository } from '../../src/candidate-workflow/repositories/prisma/prisma-budget.persistence.js';
import { PrismaIdempotencyRepository } from '../../src/candidate-workflow/repositories/prisma/prisma-idempotency.repository.js';
import {
  PrismaCandidateItemRepository,
  PrismaCandidateShortlistRepository,
} from '../../src/candidate-workflow/repositories/prisma/prisma-shortlist.repositories.js';
import {
  BUDGET_PERSISTENCE_REPOSITORY,
  CANDIDATE_ITEM_REPOSITORY,
  CANDIDATE_SHORTLIST_REPOSITORY,
  IDEMPOTENCY_REPOSITORY,
} from '../../src/candidate-workflow/repositories/repository.tokens.js';
import { CLOCK } from '../../src/common/clock.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { InMemoryPlaceRepository } from '../../src/places/repositories/in-memory/in-memory-place.repository.js';
import { createPrismaClient } from '../../src/places/repositories/prisma-client.js';
import { PLACE_REPOSITORY } from '../../src/places/repositories/repository.tokens.js';
import { PLANNING_RUN_REPOSITORY } from '../../src/planning-runs/planning-run.repository.js';
import { PrismaPlanningRunRepository } from '../../src/planning-runs/prisma-planning-run.repository.js';
import { PrismaPlanRevisionRepository } from '../../src/plans/repositories/prisma/prisma-plan-revision.repository.js';
import { PrismaPlanRepository } from '../../src/plans/repositories/prisma/prisma-plan.repository.js';
import {
  PLAN_REPOSITORY,
  PLAN_REVISION_REPOSITORY,
} from '../../src/plans/repositories/repository.tokens.js';
import { createAuthTestApp } from '../support/create-auth-test-app.js';
import { registerUser, type RegisteredUser } from '../support/register-user.js';
import { TestClock } from '../support/test-clock.js';
import { testPlace } from '../support/rule-sources.js';

/**
 * F5 Stage 2 on PostgreSQL: the plan, `SCHEDULE_GENERATED` and the completed
 * key commit together or not at all. Only the model is fake; the shortlist,
 * ledger, idempotency and plan repositories are the production ones.
 */

// Read before the test app starts: it removes DATABASE_URL from the process.
const connectionString = process.env.DATABASE_URL;

async function connect(): Promise<PrismaClient | null> {
  if (!connectionString) return null;
  try {
    const client = createPrismaClient(connectionString);
    await client.$queryRaw`SELECT 1`;
    return client;
  } catch {
    return null;
  }
}

const prisma = await connect();

// Dataset ids, because the travel-time rule reads the tracked matrix.
const placeIds = Array.from({ length: 9 }, (_, index) => `p00${index + 1}`);

const schedule = (): ModelResponse => ({
  kind: 'final',
  content: JSON.stringify({
    days: [
      {
        date: '2026-12-14',
        stops: [
          {
            placeId: placeIds[1],
            startAt: '2026-12-14T11:00:00+07:00',
            endAt: '2026-12-14T12:00:00+07:00',
            selectedItems: [
              { itemId: `${placeIds[1]}-item`, quantity: 1, memberIds: ['me'] },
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
          candidates: placeIds.map((placeId) => ({
            placeId,
            scores: { me: 7 },
            reasoning: { me: 'An indoor museum in the centre.' },
          })),
        }),
      };

describe.skipIf(prisma === null)(
  'F5 Stage 2 schedule (PostgreSQL integration)',
  () => {
    const db = (): PrismaClient => prisma!;
    let app: INestApplication;
    let close: () => Promise<void>;
    let owner: RegisteredUser;
    let runId: string;
    /** Only these are deleted: the database may already hold the dataset. */
    let createdPlaceIds: string[] = [];
    let modelCalls: number;
    let respond: (call: number) => ModelResponse | Promise<ModelResponse>;

    beforeEach(async () => {
      modelCalls = 0;
      respond = collection;
      const places = placeIds.map((id) => testPlace(id));
      const existing = await db().place.findMany({
        where: { id: { in: placeIds } },
        select: { id: true },
      });
      createdPlaceIds = placeIds.filter(
        (id) => !existing.some((place) => place.id === id),
      );
      await db().place.createMany({
        skipDuplicates: true,
        data: places.map((place) => ({
          id: place.id,
          name: place.name,
          category: place.category,
          categoryVi: place.categoryVi,
          district: place.district,
          address: place.address,
          lat: place.lat,
          lon: place.lon,
          coordPrecision: place.coordPrecision,
          description: place.description,
          indoorOutdoor: place.indoorOutdoor,
          ticketPriceVnd: 0,
          priceLevel: 1,
          typicalDurationMin: 60,
          interests: [],
          sources: [],
        })),
      });
      const model: ModelProvider = {
        id: 'fake-model',
        complete: async () => respond(++modelCalls),
      };
      const created = await createAuthTestApp({
        overrides: [
          { token: AGENT_MODEL, value: model },
          {
            token: CLOCK,
            value: new TestClock(new Date('2026-12-14T08:00:00+07:00')),
          },
          {
            token: PLACE_REPOSITORY,
            value: new InMemoryPlaceRepository(places),
          },
          {
            token: CANDIDATE_SHORTLIST_REPOSITORY,
            value: new PrismaCandidateShortlistRepository(db),
          },
          {
            token: CANDIDATE_ITEM_REPOSITORY,
            value: new PrismaCandidateItemRepository(db),
          },
          {
            token: BUDGET_PERSISTENCE_REPOSITORY,
            value: new PrismaBudgetPersistenceRepository(db),
          },
          {
            token: IDEMPOTENCY_REPOSITORY,
            value: new PrismaIdempotencyRepository(db),
          },
          {
            token: PLANNING_RUN_REPOSITORY,
            value: new PrismaPlanningRunRepository(db),
          },
          { token: PLAN_REPOSITORY, value: new PrismaPlanRepository(db) },
          {
            token: PLAN_REVISION_REPOSITORY,
            value: new PrismaPlanRevisionRepository(db),
          },
        ],
      });
      app = created.app;
      close = created.close;
      owner = await registerUser(app, 'ScheduleOwner');
      // Accounts are in memory in this harness; the foreign keys need a row.
      await db().user.create({
        data: {
          id: owner.userId,
          email: `${owner.userId}@example.invalid`,
          displayName: owner.displayName,
          passwordHash: 'test:hash',
        },
      });

      const shortlist = await request(app.getHttpServer())
        .post('/api/v1/planning-runs/shortlists')
        .set('Authorization', owner.bearer)
        .send({
          prompt: 'A museum day',
          date: '2026-12-14',
          hoursFrom: '09:00',
          hoursTo: '17:00',
          startingPoint: placeIds[0],
          amountVnd: 1_000_000,
        });
      expect(shortlist.status).toBe(201);
      runId = shortlist.body.runId;
      await request(app.getHttpServer())
        .post(`/api/v1/planning-runs/${runId}/shortlist/confirm`)
        .set('Authorization', owner.bearer)
        .set('If-Match', shortlist.headers.etag as string)
        .set('Idempotency-Key', 'confirm-1')
        .send({})
        .expect(200);
      modelCalls = 0;
      respond = schedule;
    });

    afterEach(async () => {
      await close?.();
      const ownerId = owner?.userId ?? '';
      await db().plan.updateMany({
        where: { ownerId },
        data: { currentRevisionId: null },
      });
      await db().planRevision.deleteMany({ where: { plan: { ownerId } } });
      await db().plan.deleteMany({ where: { ownerId } });
      await db().idempotencyRecord.deleteMany({ where: { ownerId } });
      const runs = await db().planningRun.findMany({ where: { ownerId } });
      const ids = runs.map((run) => run.id);
      await db().budgetAccount.deleteMany({
        where: { logicalRunId: { in: ids } },
      });
      await db().idempotencyOperation.deleteMany({
        where: { logicalRunId: { in: ids } },
      });
      await db().candidateShortlist.deleteMany({ where: { ownerId } });
      await db().planningRun.deleteMany({ where: { ownerId } });
      await db().place.deleteMany({ where: { id: { in: createdPlaceIds } } });
      await db().user.deleteMany({ where: { id: ownerId } });
    });

    afterAll(async () => {
      await db().$disconnect();
    });

    const generate = (key = 'schedule-1') =>
      request(app.getHttpServer())
        .post(`/api/v1/planning-runs/${runId}/schedule`)
        .set('Authorization', owner.bearer)
        .set('Idempotency-Key', key)
        .send({});

    const row = () =>
      db().candidateShortlist.findUniqueOrThrow({ where: { runId } });
    const planCount = () =>
      db().plan.count({ where: { ownerId: owner.userId } });
    const keyRow = () =>
      db().idempotencyRecord.findFirstOrThrow({
        where: { ownerId: owner.userId, idempotencyKey: 'schedule-1' },
      });

    it('commits the plan, the status and the key together, then replays', async () => {
      const first = await generate();

      expect(first.status).toBe(201);
      expect(await row()).toMatchObject({
        status: 'SCHEDULE_GENERATED',
        attempt: 1,
        schedulePlanId: first.body.planId,
        planningInput: { prompt: 'A museum day', amountVnd: 1_000_000 },
      });
      expect(await keyRow()).toMatchObject({
        status: 'completed',
        resultRef: first.body.planId,
      });
      expect(
        await db().plan.findUniqueOrThrow({ where: { id: first.body.planId } }),
      ).toMatchObject({ shortlistRunId: runId, currentRevisionNumber: 1 });

      const replay = await generate();
      expect(replay.status).toBe(201);
      expect(replay.headers['idempotency-replayed']).toBe('true');
      expect(replay.body.planId).toBe(first.body.planId);
      expect(modelCalls).toBe(1);

      const saved = await request(app.getHttpServer())
        .get(`/api/v1/planning-runs/${runId}/schedule`)
        .set('Authorization', owner.bearer);
      expect(saved.status).toBe(200);
      expect(saved.body.planId).toBe(first.body.planId);
    });

    it('rolls the plan and the status back when the key cannot be completed', async () => {
      // The lease runs out while the model works, so `complete`, the last write
      // of the transaction, refuses after the plan was already inserted.
      respond = async () => {
        await db().idempotencyRecord.updateMany({
          where: { ownerId: owner.userId, idempotencyKey: 'schedule-1' },
          data: { leaseExpiresAt: new Date(0) },
        });
        return schedule();
      };
      const failed = await generate();

      expect(failed.status).toBe(409);
      expect(failed.body.code).toBe('SCHEDULE_GENERATION_FAILED');
      expect(await planCount()).toBe(0);
      expect(await row()).toMatchObject({
        status: 'SCHEDULE_FAILED',
        schedulePlanId: null,
      });
      expect((await keyRow()).status).toBe('failed-retryable');

      respond = schedule;
      await generate().expect(201);
      expect(await planCount()).toBe(1);
      expect((await row()).attempt).toBe(2);
    });

    it('lets one of several simultaneous requests generate', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      respond = async () => {
        await gate;
        return schedule();
      };
      let refused = 0;
      const results = await Promise.all(
        ['schedule-1', 'schedule-1', 'schedule-2'].map(async (key) => {
          const res = await generate(key);
          // The winner is held in the model until both others were refused.
          if (res.status === 409 && ++refused === 2) release();
          return res;
        }),
      );

      expect(results.map((res) => res.status).sort((a, b) => a - b)).toEqual([
        201, 409, 409,
      ]);
      for (const res of results.filter(({ status }) => status === 409)) {
        expect(res.body.code).toBe('IDEMPOTENCY_REQUEST_IN_PROGRESS');
      }
      expect(modelCalls).toBe(1);
      expect(await planCount()).toBe(1);
    });
  },
);
