import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { PrismaPlanRepository } from '../../src/plans/repositories/prisma/prisma-plan.repository.js';
import type { Plan } from '../../src/plans/domain/plan.js';
import type { PlanRevision } from '../../src/plans/domain/plan-revision.js';

/**
 * The conditional revision append against real PostgreSQL (integration).
 *
 * Why this file exists: editing a draft used to be "read the plan, check the
 * ETag, then write the new revision and move the pointer". Two edits that read
 * the same revision could both pass the check, and the second silently
 * overwrote the first - the exact failure the rubric's two-account scenario
 * is about. `appendRevisionIfCurrent` moves the check into one conditional
 * UPDATE inside a transaction, so exactly one of them wins.
 *
 * The in-memory twin cannot prove this: it runs synchronously, so its two
 * callers never interleave. Only two real connections can race.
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
  'Conditional revision append (PostgreSQL integration)',
  () => {
    const client = () => prisma as PrismaClient;
    const plans = new PrismaPlanRepository(client);

    const createdUserIds: string[] = [];

    async function newUser(): Promise<string> {
      const user = await client().user.create({
        data: {
          id: randomUUID(),
          email: `it-atomic-${randomUUID()}@example.com`,
          displayName: 'Atomic edit integration',
          passwordHash: 'aa:bb',
        },
      });

      createdUserIds.push(user.id);

      return user.id;
    }

    afterAll(async () => {
      await client().plan.deleteMany({
        where: { ownerId: { in: createdUserIds } },
      });
      await client().user.deleteMany({ where: { id: { in: createdUserIds } } });
      await client().$disconnect();
    });

    it('lets exactly one of two concurrent edits from the same revision win', async () => {
      const ownerId = await newUser();
      const planId = randomUUID();
      const first: PlanRevision = {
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
        currentRevisionId: first.id,
        currentRevisionNumber: 1,
        status: 'draft',
      };

      await plans.createWithFirstRevision(plan, first);

      const attempt = () => {
        const next: PlanRevision = {
          id: randomUUID(),
          planId,
          revisionNumber: 2,
          content: { days: [] } as never,
          etag: `"revision-${randomUUID()}"`,
          createdAt: new Date(),
        };

        return plans.appendRevisionIfCurrent(planId, first.id, next);
      };

      // Two real connections, both having read revision 1.
      const results = await Promise.all([attempt(), attempt()]);

      expect(results.filter((result) => result !== null)).toHaveLength(1);

      const stored = await plans.findById(planId);
      expect(stored?.currentRevisionNumber).toBe(2);

      // The loser wrote nothing: one revision 1 plus one revision 2.
      expect(await client().planRevision.count({ where: { planId } })).toBe(2);
    });
  },
);
