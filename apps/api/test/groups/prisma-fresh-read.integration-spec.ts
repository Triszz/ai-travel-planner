import { randomUUID } from 'node:crypto';

import { PrismaUserRepository } from '../../src/auth/users/prisma-user.repository.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { PrismaGroupStore } from '../../src/groups/prisma-group.store.js';
import { PrismaInviteStore } from '../../src/groups/prisma-invite.store.js';

/**
 * Persistence across store instances (PostgreSQL integration).
 *
 * Every other integration spec builds one store per file, so it cannot tell a
 * real database write from a value cached in the store object. This spec
 * writes with one set of instances and reads with a brand new set, which is
 * only possible if the data is in PostgreSQL.
 *
 * Skipped when `DATABASE_URL` is not set or the database cannot be reached.
 * Every user it creates has an email that starts with `it-fresh-`; their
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
  'persistence across store instances (PostgreSQL integration)',
  () => {
    const client = () => prisma as PrismaClient;

    // Two independent sets of adapters over the same database.
    const writingGroups = new PrismaGroupStore(client);
    const writingInvites = new PrismaInviteStore(client);
    const readingGroups = new PrismaGroupStore(client);
    const readingInvites = new PrismaInviteStore(client);
    const users = new PrismaUserRepository(client);

    afterAll(async () => {
      const created = await client().user.findMany({
        where: { email: { startsWith: 'it-fresh-' } },
        select: { id: true },
      });
      const ids = created.map((user: { id: string }) => user.id);

      await client().group.deleteMany({ where: { ownerId: { in: ids } } });
      await client().user.deleteMany({ where: { id: { in: ids } } });
      await client().$disconnect();
    });

    const newUser = () =>
      users.create({
        email: `it-fresh-${randomUUID()}@example.com`,
        displayName: 'Integration',
        passwordHash: 'aa:bb',
      });

    const hash = () => randomUUID().replaceAll('-', '').padEnd(64, '0');

    it('PIF-01: a group written by one store is read back by a new store', async () => {
      const owner = await newUser();
      const created = await writingGroups.create({
        name: 'Fresh read',
        totalBudgetVnd: 2_000_000,
        ownerId: owner.id,
      });

      const read = await readingGroups.findById(created.id);

      expect(read).not.toBeNull();
      expect(read).toMatchObject({
        id: created.id,
        name: 'Fresh read',
        totalBudgetVnd: 2_000_000,
        ownerId: owner.id,
      });
      expect(read?.members).toEqual([
        expect.objectContaining({
          userId: owner.id,
          role: 'owner',
          status: 'active',
          spendingCapVnd: null,
        }),
      ]);
    });

    it('PIF-02: a total updated by one store is seen by a new store', async () => {
      const owner = await newUser();
      const created = await writingGroups.create({
        name: 'Fresh update',
        totalBudgetVnd: 1_000,
        ownerId: owner.id,
      });

      await writingGroups.updateTotal(created.id, 7_500_000);

      const read = await readingGroups.findById(created.id);

      expect(read?.totalBudgetVnd).toBe(7_500_000);
      expect(read?.name).toBe('Fresh update');
    });

    it('PIF-03: a member cap written by one store is read back by a new store', async () => {
      const owner = await newUser();
      const member = await newUser();
      const created = await writingGroups.create({
        name: 'Fresh cap',
        totalBudgetVnd: 1_000,
        ownerId: owner.id,
      });

      await writingGroups.joinGroup(created.id, member.id);
      const written = await writingGroups.setMemberCap(
        created.id,
        member.id,
        450_000,
      );

      expect(written.spendingCapVnd).toBe(450_000);

      const read = await readingGroups.findById(created.id);
      const stored = read?.members.find((entry) => entry.userId === member.id);

      expect(stored).toMatchObject({
        userId: member.id,
        role: 'member',
        status: 'active',
        spendingCapVnd: 450_000,
      });
    });

    it('PIF-04: an invite written by one store is accepted by a new store', async () => {
      const owner = await newUser();
      const joiner = await newUser();
      const created = await writingGroups.create({
        name: 'Fresh invite',
        totalBudgetVnd: 1_000,
        ownerId: owner.id,
      });
      const tokenHash = hash();

      const invite = await writingInvites.create({
        groupId: created.id,
        tokenHash,
        expiresAt: new Date(Date.now() + 3_600_000),
      });

      const found = await readingInvites.findByTokenHash(tokenHash);

      expect(found).toMatchObject({ id: invite.id, groupId: created.id });

      const member = await readingGroups.joinGroupThroughInvite(
        found!.id,
        created.id,
        joiner.id,
        new Date(),
      );

      expect(member).toMatchObject({ userId: joiner.id, status: 'active' });

      // The membership is visible through yet another instance.
      const again = await new PrismaGroupStore(client).findById(created.id);

      expect(again?.members.map((entry) => entry.userId).sort()).toEqual(
        [owner.id, joiner.id].sort(),
      );
    });

    it('PIF-05: a revoked invite is refused by a new store', async () => {
      const owner = await newUser();
      const joiner = await newUser();
      const created = await writingGroups.create({
        name: 'Fresh revoke',
        totalBudgetVnd: 1_000,
        ownerId: owner.id,
      });
      const tokenHash = hash();

      const invite = await writingInvites.create({
        groupId: created.id,
        tokenHash,
        expiresAt: new Date(Date.now() + 3_600_000),
      });

      await writingInvites.revoke(invite.id, new Date());

      const found = await readingInvites.findByTokenHash(tokenHash);
      const member = await readingGroups.joinGroupThroughInvite(
        invite.id,
        created.id,
        joiner.id,
        new Date(),
      );

      expect(found?.revokedAt).not.toBeNull();
      expect(member).toBeNull();
      expect(
        (await readingGroups.findById(created.id))?.members.map(
          (entry) => entry.userId,
        ),
      ).toEqual([owner.id]);
    });
  },
);
