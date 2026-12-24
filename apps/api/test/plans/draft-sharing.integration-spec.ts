import { randomUUID } from 'node:crypto';

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { exportPKCS8, exportSPKI, generateKeyPair } from 'jose';
import request from 'supertest';

import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/configure-app.js';
import type { Plan } from '../../src/plans/domain/plan.js';
import type { PlanRevision } from '../../src/plans/domain/plan-revision.js';
import { PrismaPlanEditorRepository } from '../../src/plans/repositories/prisma/prisma-plan-editor.repository.js';
import { PrismaPlanRepository } from '../../src/plans/repositories/prisma/prisma-plan.repository.js';

/**
 * M5-B Option B against real PostgreSQL: grant persistence, revocation,
 * membership dependence, plan isolation and two-identity row-lock concurrency.
 *
 * HTTP checks use the production AppModule with two real JWT accounts. The
 * race uses two real connections directly against the atomic repository, so it
 * cannot be hidden by the in-memory synchronous twin. No password, token or
 * personal address is written to the repository or this report.
 */

const connectionString = process.env.DATABASE_URL;

const JWT_ENV_NAMES = [
  'JWT_PUBLIC_KEY',
  'JWT_PRIVATE_KEY',
  'JWT_ISSUER',
  'JWT_AUDIENCE',
  'JWT_ACCESS_TTL_SECONDS',
] as const;

const SCHEDULE_A = {
  days: [
    {
      date: '2026-12-14',
      stops: [
        {
          placeId: 'place-001',
          startAt: '2026-12-14T08:00:00+07:00',
          endAt: '2026-12-14T09:30:00+07:00',
          selectedItems: [],
        },
      ],
    },
  ],
};
const SCHEDULE_B = {
  days: [
    {
      date: '2026-12-14',
      stops: [
        {
          placeId: 'place-001',
          startAt: '2026-12-14T09:00:00+07:00',
          endAt: '2026-12-14T10:00:00+07:00',
          selectedItems: [],
        },
      ],
    },
  ],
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
  'M5-B Option B sharing (PostgreSQL integration)',
  () => {
    const client = () => prisma!;
    let app: INestApplication;
    let previous: Record<string, string | undefined> = {};
    const createdUserIds: string[] = [];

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

      const moduleFixture = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();

      app = moduleFixture.createNestApplication({ rawBody: true });
      configureApp(app);
      await app.init();
    });

    afterAll(async () => {
      if (app) {
        await app.close();
      }

      if (createdUserIds.length > 0) {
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

      await client().$disconnect();
    });

    async function account(label: string) {
      const response = await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({
          email: `it-share-${randomUUID()}@example.com`,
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

    async function groupWithEditor(owner: { bearer: string; userId: string }) {
      const created = await request(app.getHttpServer())
        .post('/api/v1/groups')
        .set('Authorization', owner.bearer)
        .send({ name: 'Shared editors', totalBudgetVnd: 5_000_000 });
      expect(created.status).toBe(201);

      const invite = await request(app.getHttpServer())
        .post(`/api/v1/groups/${created.body.id as string}/invites`)
        .set('Authorization', owner.bearer);
      expect(invite.status).toBe(201);

      return {
        groupId: created.body.id as string,
        invite: invite.body.token as string,
      };
    }

    async function join(
      invite: string,
      member: { bearer: string },
    ): Promise<string> {
      const response = await request(app.getHttpServer())
        .post(`/api/v1/invites/${invite}/accept`)
        .set('Authorization', member.bearer);
      expect(response.status).toBe(200);

      return response.body.groupId as string;
    }

    async function createDraft(
      owner: { bearer: string },
      groupId: string,
      schedule: unknown = SCHEDULE_A,
    ) {
      const response = await request(app.getHttpServer())
        .post('/api/v1/plans')
        .set('Authorization', owner.bearer)
        .send({ schedule, groupId });
      expect(response.status).toBe(201);

      return response.body.planId as string;
    }

    function getDraft(planId: string, bearer: string) {
      return request(app.getHttpServer())
        .get(`/api/v1/plans/${planId}`)
        .set('Authorization', bearer);
    }

    function patchDraft(
      planId: string,
      etag: string,
      bearer: string,
      schedule = SCHEDULE_B,
    ) {
      return request(app.getHttpServer())
        .patch(`/api/v1/plans/${planId}`)
        .set('Authorization', bearer)
        .set('If-Match', etag)
        .send({ schedule });
    }

    function grant(planId: string, ownerBearer: string, userId: string) {
      return request(app.getHttpServer())
        .post(`/api/v1/plans/${planId}/editors`)
        .set('Authorization', ownerBearer)
        .send({ userId });
    }

    function revoke(planId: string, ownerBearer: string, userId: string) {
      return request(app.getHttpServer())
        .delete(`/api/v1/plans/${planId}/editors/${userId}`)
        .set('Authorization', ownerBearer);
    }

    it('grants and revokes across real HTTP identities, with group and plan isolation', async () => {
      const owner = await account('Integration owner');
      const editor = await account('Integration editor');
      const other = await account('Integration other');
      const outsider = await account('Integration outsider');

      const { groupId, invite } = await groupWithEditor(owner);
      expect(await join(invite, editor)).toBe(groupId);
      expect(await join(invite, other)).toBe(groupId);

      const planId = await createDraft(owner, groupId);
      const otherPlanId = await createDraft(owner, groupId);

      await getDraft(planId, editor.bearer).expect(404);
      await grant(planId, owner.bearer, outsider.userId).expect(404);
      await grant(planId, editor.bearer, editor.userId).expect(404);
      await grant(planId, owner.bearer, editor.userId).expect(201);
      await grant(planId, owner.bearer, editor.userId).expect(201);
      await grant(otherPlanId, owner.bearer, other.userId).expect(201);

      expect(
        await client().planEditor.findUnique({
          where: {
            planId_userId: { planId, userId: editor.userId },
          },
        }),
      ).not.toBeNull();

      const editorRead = await getDraft(planId, editor.bearer).expect(200);
      const ownerRead = await getDraft(planId, owner.bearer).expect(200);
      expect(editorRead.headers.etag).toBe(ownerRead.headers.etag);
      await getDraft(otherPlanId, editor.bearer).expect(404);
      await getDraft(planId, outsider.bearer).expect(404);

      const edited = await patchDraft(
        planId,
        editorRead.headers.etag,
        editor.bearer,
      ).expect(200);
      expect(edited.headers.etag).not.toBe(ownerRead.headers.etag);
      expect((await getDraft(planId, owner.bearer)).body.schedule).toEqual(
        SCHEDULE_B,
      );

      await revoke(planId, owner.bearer, editor.userId).expect(204);
      expect(
        await client().planEditor.findUnique({
          where: {
            planId_userId: { planId, userId: editor.userId },
          },
        }),
      ).toBeNull();
      await getDraft(planId, editor.bearer).expect(404);
      await patchDraft(planId, edited.headers.etag, editor.bearer).expect(404);

      await grant(planId, owner.bearer, editor.userId).expect(201);
      await client().groupMember.update({
        where: {
          groupId_userId: { groupId, userId: editor.userId },
        },
        data: { status: 'inactive' },
      });
      await getDraft(planId, editor.bearer).expect(404);
    });

    it('writes exactly one revision when two authorized identities race from one ETag', async () => {
      const ownerId = (await account('Race owner')).userId;
      const editorId = (await account('Race editor')).userId;
      const planId = randomUUID();
      const baseRevision: PlanRevision = {
        id: randomUUID(),
        planId,
        revisionNumber: 1,
        content: SCHEDULE_A as never,
        etag: `"revision-${randomUUID()}"`,
        createdAt: new Date(),
      };
      const plan: Plan = {
        id: planId,
        ownerId,
        groupId: null,
        currentRevisionId: baseRevision.id,
        currentRevisionNumber: 1,
        status: 'draft',
      };

      const firstConnection = () => client();
      const second = (
        await import('../../src/places/repositories/prisma-client.js')
      ).createPrismaClient(connectionString!);
      const plansA = new PrismaPlanRepository(firstConnection);
      const plansB = new PrismaPlanRepository(() => second);
      const editors = new PrismaPlanEditorRepository(firstConnection);

      await plansA.createWithFirstRevision(plan, baseRevision);
      await editors.create({ planId, userId: ownerId });
      await editors.create({ planId, userId: editorId });

      const attempt = (repo: PrismaPlanRepository) => {
        const next: PlanRevision = {
          id: randomUUID(),
          planId,
          revisionNumber: 2,
          content: SCHEDULE_B as never,
          etag: `"revision-${randomUUID()}"`,
          createdAt: new Date(),
        };

        return repo.appendRevisionIfCurrent(planId, baseRevision.id, next);
      };

      const results = await Promise.all([attempt(plansA), attempt(plansB)]);

      expect(results.filter((result) => result !== null)).toHaveLength(1);
      expect((await plansA.findById(planId))?.currentRevisionNumber).toBe(2);
      expect(await client().planRevision.count({ where: { planId } })).toBe(2);

      await client().plan.deleteMany({ where: { id: planId } });
      await second.$disconnect();
    });
  },
);
