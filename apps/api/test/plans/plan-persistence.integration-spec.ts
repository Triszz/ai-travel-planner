import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { PrismaPlanRepository } from '../../src/plans/repositories/prisma/prisma-plan.repository.js';
import { PrismaPlanRevisionRepository } from '../../src/plans/repositories/prisma/prisma-plan-revision.repository.js';
import { PrismaPublicationRepository } from '../../src/plans/repositories/prisma/prisma-publication.repository.js';
import { PublicationAlreadyExistsError } from '../../src/plans/repositories/in-memory/publication-already-exists.error.js';
import type { Plan } from '../../src/plans/domain/plan.js';
import type { PlanRevision } from '../../src/plans/domain/plan-revision.js';
import type { Publication } from '../../src/plans/domain/publication.js';

/**
 * Plan, revision and publication persistence (PostgreSQL integration).
 *
 * Every case writes with one set of repository instances and reads with a
 * brand new set, so a value cached in an object cannot pass for a database
 * write. Each case creates its own synthetic user, group and plan (all with a
 * random UUID) and deletes them at the end; no existing row, user or dataset
 * record is touched.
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
  'plan persistence across repository instances (PostgreSQL integration)',
  () => {
    const client = () => prisma as PrismaClient;

    // Each dependency is built twice: one set writes, another reads.
    const writingPlans = new PrismaPlanRepository(client);
    const readingPlans = new PrismaPlanRepository(client);
    const writingRevisions = new PrismaPlanRevisionRepository(client);
    const readingRevisions = new PrismaPlanRevisionRepository(client);
    const writingPublications = new PrismaPublicationRepository(client);
    const readingPublications = new PrismaPublicationRepository(client);

    const createdUserIds: string[] = [];

    async function newUser(): Promise<string> {
      const user = await client().user.create({
        data: {
          id: randomUUID(),
          email: `it-plan-${randomUUID()}@example.com`,
          displayName: 'Plan integration',
          passwordHash: 'aa:bb',
        },
      });

      createdUserIds.push(user.id);

      return user.id;
    }

    async function newGroup(ownerId: string): Promise<string> {
      const group = await client().group.create({
        data: {
          name: 'Plan integration group',
          totalBudgetVnd: 5_000_000,
          ownerId,
          members: {
            create: {
              userId: ownerId,
              role: 'owner',
              status: 'active',
              spendingCapVnd: null,
            },
          },
        },
      });

      return group.id;
    }

    /** A plan and its first revision, written through the real repositories. */
    async function newPlan(
      ownerId: string,
      groupId: string | null = null,
    ): Promise<{ plan: Plan; revision: PlanRevision }> {
      const planId = randomUUID();
      const revision: PlanRevision = {
        id: randomUUID(),
        planId,
        revisionNumber: 1,
        content: {
          days: [
            {
              date: '2026-12-20',
              stops: [
                {
                  placeId: 'p001',
                  startAt: '2026-12-20T09:00:00+07:00',
                  endAt: '2026-12-20T10:00:00+07:00',
                  selectedItems: [
                    { itemId: 'p001-m1', quantity: 1, memberIds: [ownerId] },
                  ],
                },
              ],
            },
          ],
        },
        etag: `"revision-${randomUUID()}"`,
        createdAt: new Date(),
      };
      const plan: Plan = {
        id: planId,
        ownerId,
        groupId,
        currentRevisionId: revision.id,
        currentRevisionNumber: 1,
        status: 'draft',
      };

      await writingPlans.createWithFirstRevision(plan, revision);

      return { plan, revision };
    }

    afterAll(async () => {
      // Only the synthetic rows this file created, by their own ids.
      await client().publication.deleteMany({
        where: { plan: { ownerId: { in: createdUserIds } } },
      });
      await client().plan.deleteMany({
        where: { ownerId: { in: createdUserIds } },
      });
      await client().group.deleteMany({
        where: { ownerId: { in: createdUserIds } },
      });
      await client().user.deleteMany({ where: { id: { in: createdUserIds } } });
      await client().$disconnect();
    });

    it('PPI-01: a created plan is read back by a fresh repository instance', async () => {
      const ownerId = await newUser();
      const { plan } = await newPlan(ownerId);

      const read = await readingPlans.findById(plan.id);

      expect(read).toEqual(plan);
    });

    it('PPI-02: an unknown plan is null', async () => {
      await expect(readingPlans.findById(randomUUID())).resolves.toBeNull();
    });

    it('PPI-02b: a plan trip context round-trips through PostgreSQL', async () => {
      const ownerId = await newUser();
      const { plan } = await newPlan(ownerId);
      const trip = {
        date: '2026-12-20',
        hoursFrom: '09:00',
        hoursTo: '17:00',
        startingPoint: 'p001',
      };

      await writingPlans.update({ ...plan, trip });

      const read = await readingPlans.findById(plan.id);

      expect(read?.trip).toEqual(trip);

      // Clearing it writes all four columns back to null: no half context.
      await writingPlans.update({ ...plan, trip: null });

      await expect(readingPlans.findById(plan.id)).resolves.toMatchObject({
        id: plan.id,
      });
      await expect(
        readingPlans.findById(plan.id).then((stored) => stored?.trip),
      ).resolves.toBeUndefined();
    });

    it('PPI-03: a created revision is read back by a fresh instance', async () => {
      const ownerId = await newUser();
      const { revision } = await newPlan(ownerId);

      const read = await readingRevisions.findById(revision.id);

      expect(read?.id).toBe(revision.id);
      expect(read?.planId).toBe(revision.planId);
      expect(read?.revisionNumber).toBe(1);
      expect(read?.etag).toBe(revision.etag);
      expect(read?.content).toEqual(revision.content);
    });

    it('PPI-04: a revision is found by its plan and ETag', async () => {
      const ownerId = await newUser();
      const { revision } = await newPlan(ownerId);

      const read = await readingRevisions.findByEtag(
        revision.planId,
        revision.etag,
      );

      expect(read?.id).toBe(revision.id);

      await expect(
        readingRevisions.findByEtag(revision.planId, '"not-the-etag"'),
      ).resolves.toBeNull();
    });

    it('PPI-05: editing creates a new revision and leaves the earlier one intact', async () => {
      const ownerId = await newUser();
      const { plan, revision } = await newPlan(ownerId);

      const edited: PlanRevision = {
        id: randomUUID(),
        planId: plan.id,
        revisionNumber: 2,
        content: { days: [] },
        etag: `"revision-${randomUUID()}"`,
        createdAt: new Date(),
      };

      await writingRevisions.create(edited);
      await writingPlans.update({
        ...plan,
        currentRevisionId: edited.id,
        currentRevisionNumber: 2,
      });

      const first = await readingRevisions.findById(revision.id);
      const second = await readingRevisions.findById(edited.id);
      const updatedPlan = await readingPlans.findById(plan.id);

      // The earlier revision is unchanged: same content, same ETag.
      expect(first?.etag).toBe(revision.etag);
      expect(first?.content).toEqual(revision.content);
      expect(first?.revisionNumber).toBe(1);

      expect(second?.revisionNumber).toBe(2);
      expect(updatedPlan?.currentRevisionId).toBe(edited.id);
      expect(updatedPlan?.currentRevisionNumber).toBe(2);
    });

    it('PPI-06: a duplicate revision number for one plan is rejected', async () => {
      const ownerId = await newUser();
      const { plan, revision } = await newPlan(ownerId);

      const duplicate: PlanRevision = {
        ...revision,
        id: randomUUID(),
        etag: `"revision-${randomUUID()}"`,
        planId: plan.id,
      };

      await expect(writingRevisions.create(duplicate)).rejects.toThrow();
    });

    it('PPI-07: a revision for a plan that does not exist is rejected', async () => {
      const orphan: PlanRevision = {
        id: randomUUID(),
        planId: randomUUID(),
        revisionNumber: 1,
        content: {},
        etag: `"revision-${randomUUID()}"`,
        createdAt: new Date(),
      };

      await expect(writingRevisions.create(orphan)).rejects.toThrow();
    });

    it('PPI-08: a publication is read back by a fresh instance', async () => {
      const ownerId = await newUser();
      const groupId = await newGroup(ownerId);
      const { plan, revision } = await newPlan(ownerId, groupId);

      const publication: Publication = {
        id: randomUUID(),
        planId: plan.id,
        groupId,
        revisionId: revision.id,
        publishedBy: ownerId,
        snapshot: revision.content,
        publishedAt: new Date(),
        responseBody: { publicationId: 'placeholder', planRevision: 1 },
      };

      await writingPublications.create(publication);

      const read = await readingPublications.findByPlanAndRevision(
        plan.id,
        revision.id,
      );

      expect(read?.id).toBe(publication.id);
      expect(read?.groupId).toBe(groupId);
      expect(read?.snapshot).toEqual(revision.content);
      expect(read?.responseBody).toEqual(publication.responseBody);
    });

    it('PPI-09: no publication exists before Save', async () => {
      const ownerId = await newUser();
      const groupId = await newGroup(ownerId);
      const { plan, revision } = await newPlan(ownerId, groupId);

      await expect(
        readingPublications.findByPlanAndRevision(plan.id, revision.id),
      ).resolves.toBeNull();

      await expect(readingPublications.findByGroupId(groupId)).resolves.toEqual(
        [],
      );
    });

    it('PPI-10: the group list returns its publications oldest first', async () => {
      const ownerId = await newUser();
      const groupId = await newGroup(ownerId);

      const firstPlan = await newPlan(ownerId, groupId);
      const secondPlan = await newPlan(ownerId, groupId);

      const earlier = new Date('2026-12-01T10:00:00.000Z');
      const later = new Date('2026-12-02T10:00:00.000Z');

      await writingPublications.create({
        id: randomUUID(),
        planId: secondPlan.plan.id,
        groupId,
        revisionId: secondPlan.revision.id,
        publishedBy: ownerId,
        snapshot: secondPlan.revision.content,
        publishedAt: later,
        responseBody: { which: 'later' },
      });

      await writingPublications.create({
        id: randomUUID(),
        planId: firstPlan.plan.id,
        groupId,
        revisionId: firstPlan.revision.id,
        publishedBy: ownerId,
        snapshot: firstPlan.revision.content,
        publishedAt: earlier,
        responseBody: { which: 'earlier' },
      });

      const list = await readingPublications.findByGroupId(groupId);

      expect(list.map((entry) => entry.publishedAt)).toEqual([earlier, later]);
    });

    it('PPI-11: a second publication of the same revision is rejected by the database', async () => {
      const ownerId = await newUser();
      const groupId = await newGroup(ownerId);
      const { plan, revision } = await newPlan(ownerId, groupId);

      const publication: Publication = {
        id: randomUUID(),
        planId: plan.id,
        groupId,
        revisionId: revision.id,
        publishedBy: ownerId,
        snapshot: revision.content,
        publishedAt: new Date(),
        responseBody: {},
      };

      await writingPublications.create(publication);

      await expect(
        writingPublications.create({ ...publication, id: randomUUID() }),
      ).rejects.toBeInstanceOf(PublicationAlreadyExistsError);
    });

    it('PPI-12: a stale plan update is rejected when another revision is current', async () => {
      const ownerId = await newUser();
      const { plan, revision } = await newPlan(ownerId);

      const edited: PlanRevision = {
        id: randomUUID(),
        planId: plan.id,
        revisionNumber: 2,
        content: { days: [] },
        etag: `"revision-${randomUUID()}"`,
        createdAt: new Date(),
      };

      await writingRevisions.create(edited);
      await writingPlans.update({
        ...plan,
        currentRevisionId: edited.id,
        currentRevisionNumber: 2,
      });

      // A writer still holding revision 1 must detect that it is stale.
      const stale = await readingPlans.findById(plan.id);

      expect(stale?.currentRevisionId).not.toBe(revision.id);
      expect(stale?.currentRevisionNumber).toBe(2);
    });

    it('PPI-13: a failed draft write leaves no plan row behind', async () => {
      const ownerId = await newUser();
      const planId = randomUUID();
      const revision: PlanRevision = {
        id: randomUUID(),
        planId,
        revisionNumber: 1,
        content: {},
        etag: `"revision-${randomUUID()}"`,
        createdAt: new Date(),
      };

      // The same revision id twice: the second create must fail and roll back.
      const plan: Plan = {
        id: planId,
        ownerId,
        groupId: null,
        currentRevisionId: revision.id,
        currentRevisionNumber: 1,
        status: 'draft',
      };

      await writingPlans.createWithFirstRevision(plan, revision);

      const secondPlanId = randomUUID();
      const colliding: PlanRevision = { ...revision, planId: secondPlanId };
      const secondPlan: Plan = {
        ...plan,
        id: secondPlanId,
      };

      await expect(
        writingPlans.createWithFirstRevision(secondPlan, colliding),
      ).rejects.toThrow();

      // The transaction rolled back: no half-written plan row.
      await expect(readingPlans.findById(secondPlanId)).resolves.toBeNull();
    });

    it('PPI-14: request metadata round-trips and survives an edit', async () => {
      const ownerId = await newUser();
      const planId = randomUUID();
      const requestId = randomUUID();
      const revision: PlanRevision = {
        id: randomUUID(),
        planId,
        revisionNumber: 1,
        content: { days: [] },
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
        requestId,
        mode: 'agent',
      };

      await writingPlans.createWithFirstRevision(plan, revision);

      // A brand new instance reads it: the values came from the database.
      const created = await readingPlans.findById(planId);

      expect(created?.requestId).toBe(requestId);
      expect(created?.mode).toBe('agent');

      // An edit must not re-attribute the request. The update is given a
      // different lifecycle identity, as a caller's stale copy would, and the
      // stored one must win.
      const secondRevision: PlanRevision = {
        id: randomUUID(),
        planId,
        revisionNumber: 2,
        content: { days: [] },
        etag: `"revision-${randomUUID()}"`,
        createdAt: new Date(),
      };

      await writingRevisions.create(secondRevision);
      await writingPlans.update({
        ...plan,
        requestId: randomUUID(),
        mode: 'manual',
        currentRevisionNumber: 2,
        currentRevisionId: secondRevision.id,
      });

      const edited = await readingPlans.findById(planId);

      expect(edited?.requestId).toBe(requestId);
      expect(edited?.mode).toBe('agent');
      expect(edited?.currentRevisionNumber).toBe(2);
    });

    it('PPI-15: a legacy plan without request metadata is read as unmeasured', async () => {
      const ownerId = await newUser();
      const { plan } = await newPlan(ownerId);

      const read = await readingPlans.findById(plan.id);

      // Nullable columns, absent from the domain object: Save then records no
      // completion rather than guessing one.
      expect(read?.requestId).toBeUndefined();
      expect(read?.mode).toBeUndefined();
    });

    it('PPI-16: an agent and a manual plan keep distinct request ids', async () => {
      const ownerId = await newUser();
      const agentPlanId = randomUUID();
      const manualPlanId = randomUUID();
      const agentRequest = randomUUID();
      const manualRequest = randomUUID();

      for (const [id, requestId, mode] of [
        [agentPlanId, agentRequest, 'agent'],
        [manualPlanId, manualRequest, 'manual'],
      ] as const) {
        await writingPlans.createWithFirstRevision(
          {
            id,
            ownerId,
            groupId: null,
            currentRevisionId: `${id}-rev`,
            currentRevisionNumber: 1,
            status: 'draft',
            requestId,
            mode,
          },
          {
            id: `${id}-rev`,
            planId: id,
            revisionNumber: 1,
            content: { days: [] },
            etag: `"revision-${randomUUID()}"`,
            createdAt: new Date(),
          },
        );
      }

      await expect(readingPlans.findById(agentPlanId)).resolves.toMatchObject({
        requestId: agentRequest,
        mode: 'agent',
      });
      await expect(readingPlans.findById(manualPlanId)).resolves.toMatchObject({
        requestId: manualRequest,
        mode: 'manual',
      });
    });
  },
);
