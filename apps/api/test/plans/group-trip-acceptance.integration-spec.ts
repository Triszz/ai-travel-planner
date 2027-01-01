import { randomUUID } from 'node:crypto';

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { exportPKCS8, exportSPKI, generateKeyPair } from 'jose';
import request from 'supertest';

import { AppModule } from '../../src/app.module.js';
import { AGENT_MODEL } from '../../src/agent/http/agent.module.js';
import type {
  ModelProvider,
  ModelRequest,
} from '../../src/agent/port/model-provider.js';
import { configureApp } from '../../src/configure-app.js';
import { collectionModelResponses } from '../support/collection-model-fixture.js';

/**
 * End-to-end acceptance test on a real PostgreSQL database.
 *
 * Account A creates a group and invites B, B joins, A runs a planning request
 * for that group, then confirms twice (candidates, then review) and Saves.
 * B must read the published schedule, C must not.
 *
 * Only the model is replaced (a test never calls a real model). Every other
 * store and repository is the production one.
 *
 * Skipped when `DATABASE_URL` is not set or the database cannot be reached.
 */

const connectionString = process.env.DATABASE_URL;

const JWT_ENV_NAMES = [
  'JWT_PUBLIC_KEY',
  'JWT_PRIVATE_KEY',
  'JWT_ISSUER',
  'JWT_AUDIENCE',
  'JWT_ACCESS_TTL_SECONDS',
] as const;

const TRIP_DATE = '2026-12-16';

/** The draft the fake model proposes: p001 is open 07:30-17:30. */
const DRAFT = {
  days: [
    {
      date: TRIP_DATE,
      stops: [
        {
          placeId: 'p001',
          startAt: `${TRIP_DATE}T09:00:00+07:00`,
          endAt: `${TRIP_DATE}T10:00:00+07:00`,
          selectedItems: [],
        },
      ],
    },
  ],
};

const INTENT = {
  prompt: 'A museum morning',
  date: TRIP_DATE,
  hoursFrom: '09:00',
  hoursTo: '17:00',
  startingPoint: 'p001',
};

async function connect() {
  if (!connectionString) {
    return null;
  }

  try {
    const { createPrismaClient } =
      await import('../../src/places/repositories/prisma-client.js');
    const prisma = createPrismaClient(connectionString);

    await prisma.$queryRaw`SELECT 1`;

    return prisma;
  } catch {
    return null;
  }
}

const prisma = await connect();

describe.skipIf(prisma === null)(
  'group trip acceptance: plan, confirm twice, save, share (PostgreSQL)',
  () => {
    let app: INestApplication;
    let server: () => Parameters<typeof request>[0];
    let previous: Record<string, string | undefined> = {};
    const createdUserIds: string[] = [];
    let modelRequests: ModelRequest[] = [];

    beforeAll(async () => {
      const { publicKey, privateKey } = await generateKeyPair('RS256', {
        extractable: true,
      });

      previous = Object.fromEntries(
        JWT_ENV_NAMES.map((name) => [name, process.env[name]]),
      );
      process.env.JWT_PUBLIC_KEY = await exportSPKI(publicKey);
      process.env.JWT_PRIVATE_KEY = await exportPKCS8(privateKey);
      process.env.JWT_ISSUER = 'urn:ai-travel-planner:auth';
      process.env.JWT_AUDIENCE = 'ai-travel-planner-api';
      delete process.env.JWT_ACCESS_TTL_SECONDS;

      const [searchCall, candidateReply] = collectionModelResponses([
        'me',
        'm1',
      ]);
      const fake: ModelProvider = {
        id: 'fake-model',
        complete: async (request_) => {
          modelRequests.push(request_);

          const answered = request_.messages.some(
            (message) => message.role === 'tool',
          );

          if (!answered) {
            return {
              kind: 'tool-calls',
              calls: [
                {
                  id: 'call-1',
                  name: 'get_profile',
                  arguments: { member: 'me' },
                },
              ],
            };
          }

          const hasSearch = request_.messages.some(
            (message) =>
              message.role === 'tool' && message.toolName === 'search_places',
          );

          if (!hasSearch) {
            return searchCall;
          }

          return candidateReply;
        },
      };

      const moduleFixture = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideProvider(AGENT_MODEL)
        .useValue(fake)
        .compile();

      app = moduleFixture.createNestApplication({ rawBody: true });
      configureApp(app);
      await app.init();
      server = () => app.getHttpServer();
    });

    afterAll(async () => {
      if (app) {
        await app.close();
      }

      if (prisma !== null && createdUserIds.length > 0) {
        await prisma.group.deleteMany({
          where: { ownerId: { in: createdUserIds } },
        });
        await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
      }

      for (const name of JWT_ENV_NAMES) {
        const value = previous[name];

        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    });

    async function account(label: string) {
      const response = await request(server())
        .post('/api/v1/auth/register')
        .send({
          email: `it-trip-${randomUUID()}@example.com`,
          password: 'correct-horse',
          displayName: label,
        });

      expect(response.status).toBe(201);
      createdUserIds.push(response.body.user.id as string);

      return {
        userId: response.body.user.id as string,
        bearer: `Bearer ${response.body.accessToken as string}`,
      };
    }

    it('E2E-01..10: A plans, confirms twice, saves; B reads it and C does not', async () => {
      const A = await account('Account A');
      const B = await account('Account B');
      const C = await account('Account C');

      // 1. A creates the group.
      const group = await request(server())
        .post('/api/v1/groups')
        .set('Authorization', A.bearer)
        .send({ name: 'Trip group', totalBudgetVnd: 5_000_000 });

      expect(group.status).toBe(201);
      const groupId = group.body.id as string;

      // 2. B joins through A's invite; C stays out.
      const invite = await request(server())
        .post(`/api/v1/groups/${groupId}/invites`)
        .set('Authorization', A.bearer);

      expect(invite.status).toBe(201);

      const joined = await request(server())
        .post(`/api/v1/invites/${invite.body.token as string}/accept`)
        .set('Authorization', B.bearer);

      expect(joined.status).toBe(200);
      expect(joined.body.member).toMatchObject({
        userId: B.userId,
        status: 'active',
      });

      // 3. A runs the agent for the group.
      modelRequests = [];

      const run = await request(server())
        .post('/api/v1/planning-runs')
        .set('Authorization', A.bearer)
        .set('Idempotency-Key', randomUUID())
        .send({ ...INTENT, groupId });

      expect(run.status).toBe(201);
      expect(run.body.draft).toBeTruthy();
      expect(run.body.draft.candidates).toHaveLength(8);
      expect(run.body.draft).not.toHaveProperty('days');
      expect(run.body.draft).not.toHaveProperty('stops');
      // The group budget reached the agent, and no identity did.
      const toolAnswers = modelRequests
        .flatMap((entry) => entry.messages)
        .filter((message) => message.role === 'tool')
        .map((message) => message.content);
      expect(toolAnswers.some((answer) => answer.includes('5000000'))).toBe(
        true,
      );
      expect(JSON.stringify(run.body)).not.toContain(A.userId);

      // 4. Confirmation 0: the run's validated collection becomes A's private
      // revision-1 plan, with a concrete schedule built from the candidates.
      const created = await request(server())
        .post('/api/v1/plans')
        .set('Authorization', A.bearer)
        .send({
          schedule: DRAFT,
          groupId,
          tripDate: TRIP_DATE,
          hoursFrom: INTENT.hoursFrom,
          hoursTo: INTENT.hoursTo,
          startingPoint: INTENT.startingPoint,
        });

      expect(created.status).toBe(201);
      const planId = created.body.planId as string;
      expect(created.body.status).toBe('draft');

      // 5. Confirmation 1 (candidates): edit the end time, If-Match required.
      const editedOnce = await request(server())
        .patch(`/api/v1/plans/${planId}`)
        .set('Authorization', A.bearer)
        .set('If-Match', created.body.etag as string)
        .send({
          schedule: {
            days: [
              {
                date: TRIP_DATE,
                stops: [
                  {
                    placeId: 'p001',
                    startAt: `${TRIP_DATE}T09:00:00+07:00`,
                    endAt: `${TRIP_DATE}T10:30:00+07:00`,
                    selectedItems: [],
                  },
                ],
              },
            ],
          },
        });

      expect(editedOnce.status).toBe(200);
      expect(editedOnce.body.revision).toBe(2);
      expect(editedOnce.body.etag).not.toBe(created.body.etag);

      // A stale If-Match is a conflict, never an overwrite.
      const stale = await request(server())
        .patch(`/api/v1/plans/${planId}`)
        .set('Authorization', A.bearer)
        .set('If-Match', created.body.etag as string)
        .send({ schedule: DRAFT });

      expect(stale.status).toBe(412);
      expect(stale.body.code).toBe('PLAN_REVISION_CONFLICT');

      // 6. Confirmation 2 (review): one more edit before saving.
      const editedTwice = await request(server())
        .patch(`/api/v1/plans/${planId}`)
        .set('Authorization', A.bearer)
        .set('If-Match', editedOnce.body.etag as string)
        .send({
          schedule: {
            days: [
              {
                date: TRIP_DATE,
                stops: [
                  {
                    placeId: 'p001',
                    startAt: `${TRIP_DATE}T09:00:00+07:00`,
                    endAt: `${TRIP_DATE}T11:00:00+07:00`,
                    selectedItems: [],
                  },
                ],
              },
            ],
          },
        });

      expect(editedTwice.status).toBe(200);
      expect(editedTwice.body.revision).toBe(3);

      // 7. Save, with the exact envelope the contract requires.
      const key = randomUUID();
      const save = await request(server())
        .post(`/api/v1/plans/${planId}/save`)
        .set('Authorization', A.bearer)
        .set('Idempotency-Key', key)
        .set('If-Match', editedTwice.body.etag as string)
        .set('Content-Type', 'application/json');

      expect(save.status).toBe(201);
      const publicationId = save.body.publicationId as string;
      expect(publicationId).toEqual(expect.any(String));
      expect(save.body.groupId).toBe(groupId);
      expect(save.body.planRevision).toBe(3);

      // A retry with the same key and If-Match replays, it does not publish again.
      const replay = await request(server())
        .post(`/api/v1/plans/${planId}/save`)
        .set('Authorization', A.bearer)
        .set('Idempotency-Key', key)
        .set('If-Match', editedTwice.body.etag as string)
        .set('Content-Type', 'application/json');

      expect(replay.status).toBe(200);
      expect(replay.headers['idempotency-replayed']).toBe('true');
      expect(replay.body.publicationId).toBe(publicationId);

      // 8. B reads the group's published schedules.
      const readByB = await request(server())
        .get(`/api/v1/groups/${groupId}/publications`)
        .set('Authorization', B.bearer);

      expect(readByB.status).toBe(200);
      expect(readByB.body.items).toHaveLength(1);
      expect(readByB.body.items[0]).toMatchObject({
        publicationId,
        planRevision: 3,
      });
      expect(readByB.body.items[0].schedule.days[0].stops[0].endAt).toBe(
        `${TRIP_DATE}T11:00:00+07:00`,
      );

      // 9. C is not a member: the uniform 404, and no trace of the plan.
      const readByC = await request(server())
        .get(`/api/v1/groups/${groupId}/publications`)
        .set('Authorization', C.bearer);

      expect(readByC.status).toBe(404);

      const draftByB = await request(server())
        .get(`/api/v1/plans/${planId}`)
        .set('Authorization', B.bearer);
      const draftByC = await request(server())
        .get(`/api/v1/plans/${planId}`)
        .set('Authorization', C.bearer);

      expect(draftByB.status).toBe(404);
      expect(draftByC.status).toBe(404);

      // 10. The publication is in PostgreSQL, for that group only.
      const stored = await prisma!.publication.findUnique({
        where: { id: publicationId },
      });

      expect(stored).toMatchObject({
        planId,
        groupId,
        publishedBy: A.userId,
      });
    });
  },
);
