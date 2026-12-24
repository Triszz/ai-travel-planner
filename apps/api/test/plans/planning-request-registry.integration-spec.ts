import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { PrismaPlanRepository } from '../../src/plans/repositories/prisma/prisma-plan.repository.js';
import { PrismaPlanningRequestRepository } from '../../src/plans/repositories/prisma/prisma-planning-request.repository.js';
import type { Plan } from '../../src/plans/domain/plan.js';
import type { PlanRevision } from '../../src/plans/domain/plan-revision.js';

/**
 * Planning request identity in PostgreSQL (integration).
 *
 * The registry is the authority draft creation checks, so these cases write
 * with one repository instance and read with a brand new one: a value cached
 * in an object cannot pass for a persisted row. Each case creates its own
 * synthetic user and rows (random UUIDs) and deletes them afterwards; no
 * existing row or dataset record is touched.
 *
 * Skipped when `DATABASE_URL` is not set or the database cannot be reached.
 */

const connectionString = process.env.DATABASE_URL;

async function createClient(): Promise<PrismaClient | null> {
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

const prisma = await createClient();

describe.skipIf(prisma === null)(
  'planning request identity (PostgreSQL integration)',
  () => {
    const client = () => prisma as PrismaClient;

    // One set writes, another reads: only the database can carry the value
    // between them.
    const writingRequests = new PrismaPlanningRequestRepository(client);
    const readingRequests = new PrismaPlanningRequestRepository(client);
    const writingPlans = new PrismaPlanRepository(client);
    const readingPlans = new PrismaPlanRepository(client);

    const createdUserIds: string[] = [];

    async function newUser(): Promise<string> {
      const user = await client().user.create({
        data: {
          id: randomUUID(),
          email: `it-request-${randomUUID()}@example.com`,
          displayName: 'Request integration',
          passwordHash: 'aa:bb',
        },
      });

      createdUserIds.push(user.id);

      return user.id;
    }

    /** A plan and its first revision, written through the real repositories. */
    async function newPlan(
      ownerId: string,
      requestId: string | null,
      mode: 'agent' | 'manual' | null,
    ): Promise<Plan> {
      const planId = randomUUID();
      const revision: PlanRevision = {
        id: randomUUID(),
        planId,
        revisionNumber: 1,
        content: { days: [] } as never,
        etag: `"revision-${randomUUID()}"`,
        createdAt: new Date(),
      };
      const plan: Plan = {
        id: planId,
        ownerId,
        groupId: null,
        currentRevisionId: revision.id,
        currentRevisionNumber: 1,
        status: 'draft',
        ...(requestId === null ? {} : { requestId }),
        ...(mode === null ? {} : { mode }),
      };

      await writingPlans.createWithFirstRevision(plan, revision);

      return plan;
    }

    afterAll(async () => {
      for (const userId of createdUserIds) {
        // Plans, requests and revisions cascade from the user.
        await client().user.delete({ where: { id: userId } });
      }
    });

    it('PRI-01: a minted request is read back by a fresh instance', async () => {
      const ownerId = await newUser();
      const requestId = randomUUID();

      await writingRequests.create({
        requestId,
        mode: 'manual',
        ownerId,
        createdAt: new Date(),
      });

      const stored = await readingRequests.findById(requestId);

      expect(stored?.requestId).toBe(requestId);
      expect(stored?.mode).toBe('manual');
      expect(stored?.ownerId).toBe(ownerId);
    });

    it('PRI-02: an unknown request id is null, not an empty record', async () => {
      expect(await readingRequests.findById(randomUUID())).toBeNull();
    });

    it('PRI-03: one plan per request is enforced by the database', async () => {
      const ownerId = await newUser();
      const requestId = randomUUID();

      await writingRequests.create({
        requestId,
        mode: 'agent',
        ownerId,
        createdAt: new Date(),
      });
      await newPlan(ownerId, requestId, 'agent');

      // A second plan naming the same request must be refused by the unique
      // index, not merely by application code.
      await expect(newPlan(ownerId, requestId, 'agent')).rejects.toThrow(
        /Plan_requestId_key/,
      );

      const bound = await readingPlans.findByRequestId(requestId);

      expect(bound).not.toBeNull();
    });

    it('PRI-04: a plan is found by its request id, and an unused one is null', async () => {
      const ownerId = await newUser();
      const requestId = randomUUID();

      await writingRequests.create({
        requestId,
        mode: 'agent',
        ownerId,
        createdAt: new Date(),
      });
      const plan = await newPlan(ownerId, requestId, 'agent');

      const found = await readingPlans.findByRequestId(requestId);

      expect(found?.id).toBe(plan.id);
      expect(await readingPlans.findByRequestId(randomUUID())).toBeNull();
    });

    it('PRI-05: legacy plans without request metadata still read', async () => {
      const ownerId = await newUser();
      const plan = await newPlan(ownerId, null, null);

      const stored = await readingPlans.findById(plan.id);

      // Nullable columns are untouched by the migration: absent stays absent.
      expect(stored?.id).toBe(plan.id);
      expect(stored?.requestId).toBeUndefined();
      expect(stored?.mode).toBeUndefined();
    });
  },
);
