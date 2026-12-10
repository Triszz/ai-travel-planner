import { randomUUID } from 'node:crypto';

import { PrismaUserRepository } from '../../src/auth/users/prisma-user.repository.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { PrismaGroupStore } from '../../src/groups/prisma-group.store.js';
import { effectiveCapVnd } from '../../src/groups/effective-cap.js';

/**
 * The group store against a real PostgreSQL database.
 *
 * Skipped when `DATABASE_URL` is not set or the database cannot be reached.
 * Run it with `docker compose up -d` and
 * `npm run test:integration --workspace=api`; the migrations must be applied.
 *
 * Every user it creates has an email that starts with `it-group-`; their
 * groups, members and invites are deleted at the end.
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
  'PrismaGroupStore (PostgreSQL integration)',
  () => {
    const client = () => prisma as PrismaClient;
    const store = new PrismaGroupStore(client);
    const users = new PrismaUserRepository(client);

    afterAll(async () => {
      const created = await client().user.findMany({
        where: { email: { startsWith: 'it-group-' } },
        select: { id: true },
      });
      const ids = created.map((user: { id: string }) => user.id);

      await client().group.deleteMany({ where: { ownerId: { in: ids } } });
      await client().user.deleteMany({ where: { id: { in: ids } } });
      await client().$disconnect();
    });

    function newUser() {
      return users.create({
        email: `it-group-${randomUUID()}@example.com`,
        displayName: 'Integration',
        passwordHash: 'aa:bb',
      });
    }

    it('PGI-01: create stores the group and its owner as an active member without a cap, together', async () => {
      const owner = await newUser();

      const group = await store.create({
        name: 'Trip',
        totalBudgetVnd: 4_000_000,
        ownerId: owner.id,
      });

      expect(group.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(group.members).toEqual([
        expect.objectContaining({
          userId: owner.id,
          role: 'owner',
          status: 'active',
          spendingCapVnd: null,
        }),
      ]);
    });

    it('PGI-02: findById returns exactly what was created, or null', async () => {
      const owner = await newUser();
      const created = await store.create({
        name: 'Trip',
        totalBudgetVnd: 1_000,
        ownerId: owner.id,
      });

      await expect(store.findById(created.id)).resolves.toEqual(created);
      await expect(store.findById(randomUUID())).resolves.toBe(null);
    });

    it('PGI-03: updateTotal changes the total only', async () => {
      const owner = await newUser();
      const created = await store.create({
        name: 'Trip',
        totalBudgetVnd: 1_000,
        ownerId: owner.id,
      });

      const updated = await store.updateTotal(created.id, 9_000_000);

      expect(updated).toMatchObject({
        totalBudgetVnd: 9_000_000,
        name: 'Trip',
        ownerId: owner.id,
      });
      expect(updated.updatedAt.getTime()).toBeGreaterThanOrEqual(
        created.updatedAt.getTime(),
      );
    });

    it('PGI-04: members are returned oldest first, the owner first, and leaving keeps role and cap', async () => {
      const owner = await newUser();
      const member = await newUser();
      const created = await store.create({
        name: 'Trip',
        totalBudgetVnd: 1_000,
        ownerId: owner.id,
      });

      await client().groupMember.create({
        data: {
          groupId: created.id,
          userId: member.id,
          role: 'member',
          status: 'active',
          spendingCapVnd: 200_000,
        },
      });
      await store.setMemberStatus(created.id, member.id, 'inactive');

      const group = await store.findById(created.id);

      expect(group?.members.map((entry) => entry.userId)).toEqual([
        owner.id,
        member.id,
      ]);
      expect(group?.members[1]).toMatchObject({
        role: 'member',
        status: 'inactive',
        spendingCapVnd: 200_000,
      });
    });

    it('PGI-05: setMemberStatus for someone who is not a member is an error', async () => {
      const owner = await newUser();
      const created = await store.create({
        name: 'Trip',
        totalBudgetVnd: 1_000,
        ownerId: owner.id,
      });

      await expect(
        store.setMemberStatus(created.id, randomUUID(), 'inactive'),
      ).rejects.toThrow();
    });

    it('PGI-06: a group cannot be created for an owner who does not exist, and nothing is left behind', async () => {
      const before = await client().group.count();

      await expect(
        store.create({
          name: 'Trip',
          totalBudgetVnd: 1_000,
          ownerId: randomUUID(),
        }),
      ).rejects.toThrow();

      await expect(client().group.count()).resolves.toBe(before);
    });

    describe('setMemberCap', () => {
      /** A group with an owner and one joined member, both active. */
      async function groupWithMember() {
        const owner = await newUser();
        const member = await newUser();
        const created = await store.create({
          name: 'Trip',
          totalBudgetVnd: 4_000_000,
          ownerId: owner.id,
        });

        await store.joinGroup(created.id, member.id);

        return { owner, member, groupId: created.id };
      }

      it('PGI-07: a positive cap is stored exactly', async () => {
        const { member, groupId } = await groupWithMember();

        await store.setMemberCap(groupId, member.id, 250_000);

        const group = await store.findById(groupId);
        const stored = group?.members.find(
          (entry) => entry.userId === member.id,
        );

        expect(stored?.spendingCapVnd).toBe(250_000);
      });

      it('PGI-08: a cap of 0 is stored as 0, not as null', async () => {
        const { member, groupId } = await groupWithMember();

        await store.setMemberCap(groupId, member.id, 0);

        const row = await client().groupMember.findUnique({
          where: { groupId_userId: { groupId, userId: member.id } },
        });

        expect(row?.spendingCapVnd).toBe(0);
        expect(row?.spendingCapVnd).not.toBeNull();
      });

      it('PGI-09: null clears an existing cap', async () => {
        const { member, groupId } = await groupWithMember();

        await store.setMemberCap(groupId, member.id, 150_000);
        await store.setMemberCap(groupId, member.id, null);

        const row = await client().groupMember.findUnique({
          where: { groupId_userId: { groupId, userId: member.id } },
        });

        expect(row?.spendingCapVnd).toBeNull();
      });

      it("PGI-10: one member's cap does not change another member's cap", async () => {
        const { owner, member, groupId } = await groupWithMember();

        await store.setMemberCap(groupId, owner.id, 100_000);
        await store.setMemberCap(groupId, member.id, 900_000);

        const group = await store.findById(groupId);
        const byUser = new Map(
          group?.members.map((entry) => [entry.userId, entry.spendingCapVnd]),
        );

        expect(byUser.get(owner.id)).toBe(100_000);
        expect(byUser.get(member.id)).toBe(900_000);
      });

      it('PGI-11: changing a cap leaves the role and the status untouched', async () => {
        const { member, groupId } = await groupWithMember();

        await store.setMemberCap(groupId, member.id, 42_000);

        const row = await client().groupMember.findUnique({
          where: { groupId_userId: { groupId, userId: member.id } },
        });

        expect(row).toMatchObject({ role: 'member', status: 'active' });
      });

      it('PGI-12: the effective cap uses active members only', async () => {
        const { owner, member, groupId } = await groupWithMember();
        const left = await newUser();

        await store.joinGroup(groupId, left.id);
        await store.setMemberCap(groupId, owner.id, 300_000);
        await store.setMemberCap(groupId, member.id, 200_000);
        await store.setMemberCap(groupId, left.id, 50_000);
        await store.setMemberStatus(groupId, left.id, 'inactive');

        const group = await store.findById(groupId);

        expect(effectiveCapVnd(group?.members ?? [])).toBe(200_000);
      });

      it('PGI-13: the lowest non-null cap wins among a mixture of null and set caps', async () => {
        const { owner, member, groupId } = await groupWithMember();
        const third = await newUser();

        await store.joinGroup(groupId, third.id);
        await store.setMemberCap(groupId, owner.id, null);
        await store.setMemberCap(groupId, member.id, 700_000);
        await store.setMemberCap(groupId, third.id, 120_000);

        const group = await store.findById(groupId);

        expect(effectiveCapVnd(group?.members ?? [])).toBe(120_000);
      });

      it('PGI-14: no cap anywhere means the effective cap is null', async () => {
        const { groupId } = await groupWithMember();
        const group = await store.findById(groupId);

        expect(effectiveCapVnd(group?.members ?? [])).toBeNull();
      });
    });
  },
);
