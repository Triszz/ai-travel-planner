import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { PrismaPlanRepository } from '../../src/plans/repositories/prisma/prisma-plan.repository.js';
import { PrismaPublicationRepository } from '../../src/plans/repositories/prisma/prisma-publication.repository.js';
import { MenuItemPricedItemProvider } from '../../src/plans/repositories/prisma/menu-item-priced-item.provider.js';
import { PrismaGroupStore } from '../../src/groups/prisma-group.store.js';
import { GroupStoreGroupRepository } from '../../src/plans/repositories/group-store.group.repository.js';
import { GroupStoreGroupMemberRepository } from '../../src/plans/repositories/group-store.group-member.repository.js';
import { InMemoryBudgetDataProvider } from '../../src/plans/repositories/in-memory/in-memory-budget-data-provider.js';
import { DefaultPlanValidator } from '../../src/plans/domain/plan-validator.impl.js';
import { calculateBudget } from '../../src/plans/domain/budget-calculator.js';
import type { PlanRuleSources } from '../../src/plans/domain/plan-validator.js';
import type { Schedule } from '../../src/plans/domain/schedule.js';
import type { Plan } from '../../src/plans/domain/plan.js';
import type { PlanRevision } from '../../src/plans/domain/plan-revision.js';

/**
 * The Save path against real PostgreSQL (integration).
 *
 * Everything on the path is the production implementation: the plan,
 * revision and publication repositories, the menu-item price provider, the
 * group store and the real `DefaultPlanValidator`. Only the M6 rule sources
 * (place opening hours, travel time, rain) are synthetic, because B-01 is
 * still open and these cases exercise persistence and pricing, not the rules.
 *
 * Each case creates its own user, group and plan and deletes them at the end.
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

/** A menu item that really exists in the imported dataset. */
const SEEDED_PLACE_ID = 'p001';
const SEEDED_ITEM_ID = 'p001-m1';

describe.skipIf(prisma === null)(
  'Save path with persisted plans and prices (PostgreSQL integration)',
  () => {
    const client = () => prisma as PrismaClient;

    const plans = new PrismaPlanRepository(client);
    const publications = new PrismaPublicationRepository(client);
    const groups = new PrismaGroupStore(client);
    const groupRepository = new GroupStoreGroupRepository(groups);
    const groupMembers = new GroupStoreGroupMemberRepository(groups);
    const menuPrices = new MenuItemPricedItemProvider({
      findByPlaceId: async (placeId: string) => {
        const rows = await client().menuItem.findMany({ where: { placeId } });

        return rows.map((row) => ({
          itemId: row.itemId,
          placeId: row.placeId,
          name: row.name,
          kind: row.kind as 'ticket',
          priceVnd: row.priceVnd,
        }));
      },
    });

    const budgetData = new InMemoryBudgetDataProvider(
      plans,
      groupRepository,
      groupMembers,
      menuPrices,
    );

    // B-01 is open: the request context is not available on the Save path,
    // so the rules that need it are given explicit values here.
    const ruleSources: PlanRuleSources = {
      findPlace: async (placeId: string) => {
        if (placeId !== SEEDED_PLACE_ID) {
          return null;
        }

        // The real persisted menu of the place, so V1 sees the same items
        // the price provider reads.
        const menuItems = await client().menuItem.findMany({
          where: { placeId },
        });

        return {
          id: SEEDED_PLACE_ID,
          name: 'Seeded place',
          nameEn: null,
          category: 'museum',
          categoryVi: 'museum',
          district: 'Quận 1',
          address: '1 Seeded Street',
          lat: 10.7,
          lon: 106.7,
          coordPrecision: 'poi',
          description: '',
          indoorOutdoor: 'indoor',
          ticketPriceVnd: 0,
          priceLevel: 1,
          typicalDurationMin: 60,
          openingHoursNote: null,
          interests: [],
          sources: [],
          openingHours: {
            mon: [{ startMinute: 0, endMinute: 1440 }],
            tue: [{ startMinute: 0, endMinute: 1440 }],
            wed: [{ startMinute: 0, endMinute: 1440 }],
            thu: [{ startMinute: 0, endMinute: 1440 }],
            fri: [{ startMinute: 0, endMinute: 1440 }],
            sat: [{ startMinute: 0, endMinute: 1440 }],
            sun: [{ startMinute: 0, endMinute: 1440 }],
          },
          menuItems: menuItems.map((row) => ({
            itemId: row.itemId,
            placeId: row.placeId,
            name: row.name,
            kind: row.kind as 'ticket',
            priceVnd: row.priceVnd,
          })),
        };
      },
      travelMinutes: async () => 10,
      rainAt: async () => 0,
    };

    const validator = new DefaultPlanValidator(budgetData, ruleSources);

    const createdUserIds: string[] = [];

    async function newUser(): Promise<string> {
      const user = await client().user.create({
        data: {
          id: randomUUID(),
          email: `it-save-${randomUUID()}@example.com`,
          displayName: 'Save integration',
          passwordHash: 'aa:bb',
        },
      });

      createdUserIds.push(user.id);

      return user.id;
    }

    afterAll(async () => {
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

    /** A schedule with one stop and one selected dataset item. */
    function scheduleWith(
      quantity: number,
      ownerId: string,
      itemId = SEEDED_ITEM_ID,
    ): Schedule {
      return {
        days: [
          {
            date: '2026-12-21',
            stops: [
              {
                placeId: SEEDED_PLACE_ID,
                startAt: '2026-12-21T09:00:00+07:00',
                endAt: '2026-12-21T10:00:00+07:00',
                selectedItems: [{ itemId, quantity, memberIds: [ownerId] }],
              },
            ],
          },
        ],
      };
    }

    async function newDraft(
      ownerId: string,
      groupId: string,
      schedule: Schedule,
    ): Promise<{ plan: Plan; revision: PlanRevision }> {
      const planId = randomUUID();
      const revision: PlanRevision = {
        id: randomUUID(),
        planId,
        revisionNumber: 1,
        content: schedule as never,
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

      await plans.createWithFirstRevision(plan, revision);

      return { plan, revision };
    }

    /** Publishes exactly like Save: validate, then persist atomically. */
    async function save(
      plan: Plan,
      revision: PlanRevision,
    ): Promise<{ status: 'published' | 'rejected'; violations: string[] }> {
      const validation = await validator.validate(revision.content, {
        planId: plan.id,
        revisionId: revision.id,
        revisionNumber: revision.revisionNumber,
        asOf: (revision.content as unknown as Schedule).days[0]!.date,
      });

      if (validation.validation.status !== 'passed') {
        return {
          status: 'rejected',
          violations: validation.validation.violations.map(
            (violation) => violation.code,
          ),
        };
      }

      const publicationId = randomUUID();

      await publications.create({
        id: publicationId,
        planId: plan.id,
        groupId: plan.groupId!,
        revisionId: revision.id,
        publishedBy: plan.ownerId,
        snapshot: revision.content as never,
        publishedAt: new Date(),
        responseBody: {
          publicationId,
          planRevision: revision.revisionNumber,
        } as never,
      });

      return { status: 'published', violations: [] };
    }

    it('SPI-01: a draft is saved from persisted data with a real menu price', async () => {
      const ownerId = await newUser();
      const group = await groups.create({
        name: 'Save integration',
        totalBudgetVnd: 10_000_000,
        ownerId,
      });
      const { plan, revision } = await newDraft(
        ownerId,
        group.id,
        scheduleWith(2, ownerId),
      );

      const result = await save(plan, revision);

      expect(result).toEqual({ status: 'published', violations: [] });

      const readPublication = await publications.findByPlanAndRevision(
        plan.id,
        revision.id,
      );

      expect(readPublication).not.toBeNull();
      expect(readPublication?.publishedBy).toBe(ownerId);

      // The persisted price is the dataset's, not an invented default.
      const menuRow = await client().menuItem.findUniqueOrThrow({
        where: { itemId: SEEDED_ITEM_ID },
      });
      const prices = await menuPrices.findPrices([
        { placeId: SEEDED_PLACE_ID, itemId: SEEDED_ITEM_ID },
      ]);

      expect(prices).toEqual([
        {
          placeId: SEEDED_PLACE_ID,
          itemId: SEEDED_ITEM_ID,
          unitPriceVnd: menuRow.priceVnd,
        },
      ]);
    });

    it('SPI-02: the publication is visible to the group only after Save', async () => {
      const ownerId = await newUser();
      const group = await groups.create({
        name: 'Visibility',
        totalBudgetVnd: 10_000_000,
        ownerId,
      });
      const { plan, revision } = await newDraft(
        ownerId,
        group.id,
        scheduleWith(1, ownerId),
      );

      await expect(publications.findByGroupId(group.id)).resolves.toEqual([]);

      await save(plan, revision);

      const visible = await publications.findByGroupId(group.id);

      expect(visible).toHaveLength(1);
      expect(visible[0]?.revisionId).toBe(revision.id);
    });

    it('SPI-03: a failed validation publishes nothing', async () => {
      const ownerId = await newUser();
      const group = await groups.create({
        name: 'Rejected',
        totalBudgetVnd: 1_000,
        ownerId,
      });
      // A price far above the group budget.
      const { plan, revision } = await newDraft(
        ownerId,
        group.id,
        scheduleWith(50, ownerId),
      );

      const result = await save(plan, revision);

      expect(result.status).toBe('rejected');
      expect(result.violations).toContain('GROUP_BUDGET_EXCEEDED');

      await expect(publications.findByGroupId(group.id)).resolves.toEqual([]);
    });

    it('SPI-04: an unknown item is rejected and never priced as zero', async () => {
      const ownerId = await newUser();
      const group = await groups.create({
        name: 'Unknown item',
        totalBudgetVnd: 10_000_000,
        ownerId,
      });
      const { plan, revision } = await newDraft(
        ownerId,
        group.id,
        scheduleWith(1, ownerId, 'does-not-exist'),
      );

      await expect(
        menuPrices.findPrices([
          { placeId: SEEDED_PLACE_ID, itemId: 'does-not-exist' },
        ]),
      ).rejects.toMatchObject({ code: 'item-price-not-found' });

      const result = await save(plan, revision);

      expect(result.status).toBe('rejected');

      await expect(publications.findByGroupId(group.id)).resolves.toEqual([]);
    });

    it('SPI-6-01: the validator and the agent cost tool share the budget calculator', async () => {
      const ownerId = await newUser();
      const group = await groups.create({
        name: 'Shared math',
        totalBudgetVnd: 10_000_000,
        ownerId,
      });
      const schedule = scheduleWith(3, ownerId);
      const { plan, revision } = await newDraft(ownerId, group.id, schedule);

      const validation = await validator.validate(revision.content, {
        planId: plan.id,
        revisionId: revision.id,
        revisionNumber: revision.revisionNumber,
        asOf: (revision.content as unknown as Schedule).days[0]!.date,
      });

      const budgetInput = await budgetData.loadBudgetInput(schedule, {
        planId: plan.id,
        revisionId: revision.id,
        revisionNumber: revision.revisionNumber,
      });
      const direct = calculateBudget({ schedule, ...budgetInput });

      expect(validation.budget).toEqual(direct);
    });
  },
);
