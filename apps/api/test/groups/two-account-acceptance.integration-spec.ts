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
 * The two-account acceptance test (B-02), against a real PostgreSQL database.
 *
 * Unlike the HTTP suites, every store and repository here is the production
 * one: users, groups, members, invites, plans, revisions and publications all
 * go through PostgreSQL, and both accounts are authenticated by two separate
 * real tokens. Only the model provider is replaced, because a planning run
 * must not call a real model in a test.
 *
 * Account A creates the group and the invite, account B joins through it,
 * account C is an unrelated bystander. Every account is disposable: its email
 * starts with `it-acct-`, and everything it owns is deleted at the end by its
 * exact id.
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

const PROBLEM = 'urn:ai-travel-planner:problems:';

/**
 * The 8 tool-grounded collection candidates the fake model proposes in
 * Stage 1. Schedules belong to later workflow stages and are forbidden here.
 */
const COLLECTION_RESPONSE = collectionModelResponses(['me', 'm1'])[1]!.content;

const INTENT = {
  prompt: 'A museum day',
  date: '2026-12-14',
  hoursFrom: '09:00',
  hoursTo: '17:00',
  startingPoint: 'p001',
};

/**
 * A one-line view of the `get_profile` tool answer, used only to correlate a
 * captured answer with its originating planning run. Never shown to the model.
 */
function parseRequestId(toolContent: string): string {
  const parsed: unknown = JSON.parse(toolContent);
  const requestId = (parsed as { data?: { requestId?: unknown } })?.data
    ?.requestId;
  if (typeof requestId !== 'string' || requestId.length === 0) {
    throw new Error('get_profile answer has no requestId');
  }
  return requestId;
}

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
  'two-account group workflow (PostgreSQL integration)',
  () => {
    let app: INestApplication;
    let server: () => Parameters<typeof request>[0];
    let previous: Record<string, string | undefined> = {};
    const createdUserIds: string[] = [];
    let modelRequests: ModelRequest[] = [];

    const client = () => prisma!;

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

      const fake: ModelProvider = {
        id: 'fake-model',
        complete: async (request_) => {
          modelRequests.push(request_);

          // First call of a run: ask for the caller's own profile (which is
          // where the persisted group budget and member cap reach the agent),
          // then read the checked places through the real search_places tool.
          // On the final turn: return the grounded candidate list.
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
            return {
              kind: 'tool-calls',
              calls: [
                {
                  id: 'search-places',
                  name: 'search_places',
                  arguments: {},
                },
              ],
            };
          }

          return { kind: 'final', content: COLLECTION_RESPONSE };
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
        // Only the rows of the accounts this test made, by exact id. Groups
        // go first: the owner relation would otherwise refuse the user row.
        await client().group.deleteMany({
          where: { ownerId: { in: createdUserIds } },
        });
        await client().user.deleteMany({
          where: { id: { in: createdUserIds } },
        });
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

    /** Registers one account through the real endpoint; returns its bearer. */
    async function account(label: string) {
      const response = await request(server())
        .post('/api/v1/auth/register')
        .send({
          email: `it-acct-${randomUUID()}@example.com`,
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

    it('ACC-01..04: A creates a group in PostgreSQL and is its active owner', async () => {
      const A = await account('Account A');
      const created = await request(server())
        .post('/api/v1/groups')
        .set('Authorization', A.bearer)
        // A client-supplied owner is inert: the session decides.
        .send({
          name: 'Acceptance group',
          totalBudgetVnd: 5_000_000,
          ownerId: 'someone-else',
        });

      expect(created.status).toBe(201);
      expect(created.body.ownerId).toBe(A.userId);

      const stored = await client().group.findUnique({
        where: { id: created.body.id as string },
        include: { members: true },
      });

      expect(stored).toMatchObject({
        name: 'Acceptance group',
        totalBudgetVnd: 5_000_000,
        ownerId: A.userId,
      });
      expect(stored?.members).toEqual([
        expect.objectContaining({
          userId: A.userId,
          role: 'owner',
          status: 'active',
          spendingCapVnd: null,
        }),
      ]);
    });

    it('ACC-05..11: A invites, B joins with a second session, both list the group', async () => {
      const A = await account('Account A');
      const B = await account('Account B');
      const group = (
        await request(server())
          .post('/api/v1/groups')
          .set('Authorization', A.bearer)
          .send({ name: 'Shared trip', totalBudgetVnd: 8_000_000 })
      ).body as { id: string };

      const invite = await request(server())
        .post(`/api/v1/groups/${group.id}/invites`)
        .set('Authorization', A.bearer);

      expect(invite.status).toBe(201);
      // The token is a 43-character URL-safe secret, shown once.
      expect(invite.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);

      const joined = await request(server())
        .post(`/api/v1/invites/${invite.body.token as string}/accept`)
        .set('Authorization', B.bearer);

      expect(joined.status).toBe(200);
      expect(joined.body.groupId).toBe(group.id);
      expect(joined.body.member).toMatchObject({
        userId: B.userId,
        role: 'member',
        status: 'active',
      });

      const membership = await client().groupMember.findUnique({
        where: { groupId_userId: { groupId: group.id, userId: B.userId } },
      });

      expect(membership).toMatchObject({ role: 'member', status: 'active' });

      const listB = await request(server())
        .get('/api/v1/groups')
        .set('Authorization', B.bearer);

      expect(listB.status).toBe(200);
      expect(listB.body).toEqual([
        expect.objectContaining({
          id: group.id,
          name: 'Shared trip',
          totalBudgetVnd: 8_000_000,
          memberRole: 'member',
          spendingCapVnd: null,
          activeMemberCount: 2,
        }),
      ]);

      const detailA = await request(server())
        .get(`/api/v1/groups/${group.id}`)
        .set('Authorization', A.bearer);
      const detailB = await request(server())
        .get(`/api/v1/groups/${group.id}`)
        .set('Authorization', B.bearer);

      expect(detailA.status).toBe(200);
      expect(detailB.status).toBe(200);
      expect(detailA.body.totalBudgetVnd).toBe(detailB.body.totalBudgetVnd);
      expect(
        (detailA.body.members as Array<{ userId: string }>).map(
          (member) => member.userId,
        ),
      ).toEqual(
        (detailB.body.members as Array<{ userId: string }>).map(
          (member) => member.userId,
        ),
      );
    });

    it('ACC-12..16: A and B set their own caps independently; neither can change the other’s', async () => {
      const A = await account('Account A');
      const B = await account('Account B');
      const group = (
        await request(server())
          .post('/api/v1/groups')
          .set('Authorization', A.bearer)
          .send({ name: 'Caps trip', totalBudgetVnd: 8_000_000 })
      ).body as { id: string };

      const invite = await request(server())
        .post(`/api/v1/groups/${group.id}/invites`)
        .set('Authorization', A.bearer);
      await request(server())
        .post(`/api/v1/invites/${invite.body.token as string}/accept`)
        .set('Authorization', B.bearer);

      const setCap = (bearer: string, target: string, cap: number) =>
        request(server())
          .patch(`/api/v1/groups/${group.id}/members/${target}/cap`)
          .set('Authorization', bearer)
          .send({ spendingCapVnd: cap });

      expect((await setCap(A.bearer, A.userId, 600_000)).status).toBe(200);
      expect((await setCap(B.bearer, B.userId, 250_000)).status).toBe(200);

      const caps = await client().groupMember.findMany({
        where: { groupId: group.id, userId: { in: [A.userId, B.userId] } },
        select: { userId: true, spendingCapVnd: true },
      });
      const capOf = (userId: string) =>
        caps.find((entry) => entry.userId === userId)?.spendingCapVnd;

      expect(capOf(A.userId)).toBe(600_000);
      expect(capOf(B.userId)).toBe(250_000);

      // A cannot change B's cap, and B cannot change A's: not even the owner.
      const aChangesB = await setCap(A.bearer, B.userId, 999_000_000);
      const bChangesA = await setCap(B.bearer, A.userId, 999_000_000);

      expect(aChangesB.status).toBe(403);
      expect(aChangesB.body.type).toBe(`${PROBLEM}cap-forbidden`);
      expect(bChangesA.status).toBe(403);

      // The group total is a separate value and was not raised by a cap.
      const stored = await client().group.findUnique({
        where: { id: group.id },
        select: { totalBudgetVnd: true },
      });

      expect(stored?.totalBudgetVnd).toBe(8_000_000);
    });

    it('ACC-17: an unrelated account cannot read the group', async () => {
      const A = await account('Account A');
      const C = await account('Account C');
      const group = (
        await request(server())
          .post('/api/v1/groups')
          .set('Authorization', A.bearer)
          .send({ name: 'Private trip', totalBudgetVnd: 1_000_000 })
      ).body as { id: string };

      const response = await request(server())
        .get(`/api/v1/groups/${group.id}`)
        .set('Authorization', C.bearer);

      expect(response.status).toBe(404);
      expect(response.body.type).toBe(`${PROBLEM}group-not-found`);

      // And it is not in C's list either.
      const list = await request(server())
        .get('/api/v1/groups')
        .set('Authorization', C.bearer);

      expect(list.body).toEqual([]);
    });

    it('ACC-18..22: A and B run a planning request for the group; no publication is created', async () => {
      const A = await account('Account A');
      const B = await account('Account B');
      const group = (
        await request(server())
          .post('/api/v1/groups')
          .set('Authorization', A.bearer)
          .send({ name: 'Planning trip', totalBudgetVnd: 3_000_000 })
      ).body as { id: string };

      const invite = await request(server())
        .post(`/api/v1/groups/${group.id}/invites`)
        .set('Authorization', A.bearer);
      await request(server())
        .post(`/api/v1/invites/${invite.body.token as string}/accept`)
        .set('Authorization', B.bearer);

      modelRequests = [];

      const runIds: string[] = [];
      const callsByRunId = new Map<string, number>();

      for (const account_ of [A, B]) {
        const response = await request(server())
          .post('/api/v1/planning-runs')
          .set('Authorization', account_.bearer)
          .set('Idempotency-Key', randomUUID())
          .send({ ...INTENT, groupId: group.id });

        expect(response.status).toBe(201);
        expect(response.body.draft).toBeTruthy();
        expect(response.body.draft.candidates).toHaveLength(8);
        expect(response.body.draft).not.toHaveProperty('days');
        // The run never echoes the caller's identity back.
        expect(JSON.stringify(response.body)).not.toContain(account_.userId);
        runIds.push(response.body.runId as string);
      }

      // The backend read the group and its members from PostgreSQL for each
      // run: the get_profile tool answer carries the persisted total and the
      // caller's own persisted cap, while search_places answers carry only
      // place summaries. No user id or email reaches the model.
      // Agent-loop turns replay earlier tool messages, so each run's profile
      // answer appears in every later turn: correlate by the requestId the
      // production get_profile tool copies from the planning request, not by
      // array length.
      expect(new Set(runIds).size).toBe(2);

      const profileAnswers = new Map<string, string>();
      const profileRequestIds = new Set<string>();
      for (const entry of modelRequests) {
        for (const message of entry.messages) {
          if (message.role !== 'tool') {
            continue;
          }
          if (message.toolName === 'get_profile') {
            const requestId = parseRequestId(message.content);
            profileRequestIds.add(requestId);
            if (!profileAnswers.has(requestId)) {
              profileAnswers.set(requestId, message.content);
            }
            callsByRunId.set(requestId, (callsByRunId.get(requestId) ?? 0) + 1);
          }
        }
      }

      // Every planning run received its own profile answer with the persisted
      // group budget, regardless of how many times the loop replayed it.
      expect(profileRequestIds).toEqual(new Set(runIds));
      expect([...profileAnswers.keys()].sort()).toEqual([...runIds].sort());
      for (const runId of runIds) {
        const answer = profileAnswers.get(runId);
        expect(answer).toBeDefined();
        expect(callsByRunId.get(runId)).toBeGreaterThanOrEqual(1);
        expect(answer).toContain('3000000');
        expect(answer).toContain('"budgetKind":"group"');
      }

      const placeAnswers = modelRequests
        .flatMap((entry) => entry.messages)
        .filter(
          (message) =>
            message.role === 'tool' && message.toolName === 'search_places',
        )
        .map((message) => message.content);

      expect(placeAnswers.length).toBeGreaterThanOrEqual(2);
      expect(placeAnswers.every((answer) => answer.includes('"items":'))).toBe(
        true,
      );

      // The prompt the model receives names the trip, never the caller: no
      // user id and no email. (The get_profile answer does echo the caller's
      // own member id, which is its documented M3 contract.)
      const prompt = JSON.stringify(modelRequests[0]);

      for (const account_ of [A, B]) {
        expect(prompt).not.toContain(account_.userId);
      }
      expect(prompt).not.toMatch(/it-acct-[0-9a-f-]+@example\.com/);

      // Nothing was published by listing, inviting, joining or running.
      const publications = await request(server())
        .get(`/api/v1/groups/${group.id}/publications`)
        .set('Authorization', A.bearer);

      expect(publications.status).toBe(200);
      expect(publications.body.items).toEqual([]);
    });

    it('ACC-23: a removed member loses access even though the id is still known', async () => {
      const A = await account('Account A');
      const B = await account('Account B');
      const group = (
        await request(server())
          .post('/api/v1/groups')
          .set('Authorization', A.bearer)
          .send({ name: 'Removal trip', totalBudgetVnd: 1_000_000 })
      ).body as { id: string };

      const invite = await request(server())
        .post(`/api/v1/groups/${group.id}/invites`)
        .set('Authorization', A.bearer);
      await request(server())
        .post(`/api/v1/invites/${invite.body.token as string}/accept`)
        .set('Authorization', B.bearer);

      const left = await request(server())
        .post(`/api/v1/groups/${group.id}/leave`)
        .set('Authorization', B.bearer);

      expect(left.status).toBe(204);

      // The browser may still remember the group id; the backend does not care.
      const read = await request(server())
        .get(`/api/v1/groups/${group.id}`)
        .set('Authorization', B.bearer);
      const run = await request(server())
        .post('/api/v1/planning-runs')
        .set('Authorization', B.bearer)
        .set('Idempotency-Key', randomUUID())
        .send({ ...INTENT, groupId: group.id });

      expect(read.status).toBe(404);
      expect(run.status).toBe(404);
      expect(run.body.code).toBe('GROUP_NOT_FOUND');
      expect(
        (
          await request(server())
            .get('/api/v1/groups')
            .set('Authorization', B.bearer)
        ).body,
      ).toEqual([]);
    });
  },
);
