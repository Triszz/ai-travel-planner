import { randomUUID } from 'node:crypto';

import { PrismaUserRepository } from '../../src/auth/users/prisma-user.repository.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { PrismaGroupStore } from '../../src/groups/prisma-group.store.js';
import { PrismaInviteStore } from '../../src/groups/prisma-invite.store.js';

/**
 * The invite store and `joinGroup` against a real PostgreSQL database.
 *
 * Skipped when `DATABASE_URL` is not set or the database cannot be reached.
 * Users it creates have an email that starts with `it-invite-`; their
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
  'invites and joining (PostgreSQL integration)',
  () => {
    const client = () => prisma as PrismaClient;
    const invites = new PrismaInviteStore(client);
    const groups = new PrismaGroupStore(client);
    const users = new PrismaUserRepository(client);

    afterAll(async () => {
      const created = await client().user.findMany({
        where: { email: { startsWith: 'it-invite-' } },
        select: { id: true },
      });
      const ids = created.map((user: { id: string }) => user.id);

      await client().group.deleteMany({ where: { ownerId: { in: ids } } });
      await client().user.deleteMany({ where: { id: { in: ids } } });
      await client().$disconnect();
    });

    const newUser = () =>
      users.create({
        email: `it-invite-${randomUUID()}@example.com`,
        displayName: 'Integration',
        passwordHash: 'aa:bb',
      });

    async function newGroup() {
      const owner = await newUser();
      const group = await groups.create({
        name: 'Trip',
        totalBudgetVnd: 1_000,
        ownerId: owner.id,
      });

      return { owner, group };
    }

    const hash = () => randomUUID().replaceAll('-', '').padEnd(64, '0');

    it('PII-01: create stores the invite and findById and findByTokenHash return it', async () => {
      const { group } = await newGroup();
      const tokenHash = hash();
      const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000);

      const invite = await invites.create({
        groupId: group.id,
        tokenHash,
        expiresAt,
      });

      expect(invite).toMatchObject({
        groupId: group.id,
        tokenHash,
        revokedAt: null,
      });
      expect(invite.expiresAt.getTime()).toBe(expiresAt.getTime());
      await expect(invites.findById(invite.id)).resolves.toEqual(invite);
      await expect(invites.findByTokenHash(tokenHash)).resolves.toEqual(invite);
      await expect(invites.findById(randomUUID())).resolves.toBe(null);
      await expect(invites.findByTokenHash(hash())).resolves.toBe(null);
    });

    it('PII-02: two invites cannot share a token hash', async () => {
      const { group } = await newGroup();
      const tokenHash = hash();
      const expiresAt = new Date(Date.now() + 1000);

      await invites.create({ groupId: group.id, tokenHash, expiresAt });

      await expect(
        invites.create({ groupId: group.id, tokenHash, expiresAt }),
      ).rejects.toThrow();
    });

    it('PII-03: revoke sets revokedAt once; a second revoke keeps the first time', async () => {
      const { group } = await newGroup();
      const invite = await invites.create({
        groupId: group.id,
        tokenHash: hash(),
        expiresAt: new Date(Date.now() + 1000),
      });
      const first = new Date('2026-12-08T10:00:00.000Z');

      await invites.revoke(invite.id, first);
      await invites.revoke(invite.id, new Date('2026-12-09T10:00:00.000Z'));

      expect((await invites.findById(invite.id))?.revokedAt?.getTime()).toBe(
        first.getTime(),
      );
    });

    it('PII-04: deleting the group deletes its invites', async () => {
      const { group } = await newGroup();
      const invite = await invites.create({
        groupId: group.id,
        tokenHash: hash(),
        expiresAt: new Date(Date.now() + 1000),
      });

      await client().group.delete({ where: { id: group.id } });

      await expect(invites.findById(invite.id)).resolves.toBe(null);
    });

    it('PJG-01: joinGroup adds an active member (role member, no cap)', async () => {
      const { group } = await newGroup();
      const joiner = await newUser();

      const member = await groups.joinGroup(group.id, joiner.id);

      expect(member).toMatchObject({
        userId: joiner.id,
        role: 'member',
        status: 'active',
        spendingCapVnd: null,
      });
    });

    it('PJG-02: joinGroup brings back a member who left, with the same cap', async () => {
      const { group } = await newGroup();
      const joiner = await newUser();

      await client().groupMember.create({
        data: {
          groupId: group.id,
          userId: joiner.id,
          role: 'member',
          status: 'inactive',
          spendingCapVnd: 300_000,
        },
      });

      await expect(
        groups.joinGroup(group.id, joiner.id),
      ).resolves.toMatchObject({
        status: 'active',
        role: 'member',
        spendingCapVnd: 300_000,
      });
    });

    it('PJG-03: joinGroup brings back an inactive owner as the owner', async () => {
      const { owner, group } = await newGroup();

      await groups.setMemberStatus(group.id, owner.id, 'inactive');

      await expect(groups.joinGroup(group.id, owner.id)).resolves.toMatchObject(
        {
          role: 'owner',
          status: 'active',
        },
      );
    });

    it('PJG-04: the same user joining many times at the same moment leaves exactly one member', async () => {
      const { group } = await newGroup();
      const joiner = await newUser();

      const results = await Promise.allSettled(
        Array.from({ length: 5 }, () => groups.joinGroup(group.id, joiner.id)),
      );

      expect(results.every((result) => result.status === 'fulfilled')).toBe(
        true,
      );
      await expect(
        client().groupMember.count({
          where: { groupId: group.id, userId: joiner.id },
        }),
      ).resolves.toBe(1);
    });

    it('PJG-05: joinGroup for a group that does not exist is an error', async () => {
      const joiner = await newUser();

      await expect(groups.joinGroup(randomUUID(), joiner.id)).rejects.toThrow();
    });
  },
);
