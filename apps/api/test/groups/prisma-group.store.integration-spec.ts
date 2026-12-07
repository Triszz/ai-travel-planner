import { randomUUID } from 'node:crypto';

import { PrismaUserRepository } from '../../src/auth/users/prisma-user.repository.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { PrismaGroupStore } from '../../src/groups/prisma-group.store.js';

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
  },
);
