import { randomUUID } from 'node:crypto';

import { Client } from 'pg';

import { PrismaUserRepository } from '../../src/auth/users/prisma-user.repository.js';
import { systemClock } from '../../src/common/clock.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { PrismaGroupStore } from '../../src/groups/prisma-group.store.js';
import { PrismaInviteStore } from '../../src/groups/prisma-invite.store.js';
import { hashInviteToken, INVITE_TTL_MS } from '../../src/groups/invite.js';
import { InvitesService } from '../../src/groups/invites.service.js';
import { createPrismaClient } from '../../src/places/repositories/prisma-client.js';

/**
 * The accept/revoke interleaving, against a real PostgreSQL database.
 *
 * The race this file pins down:
 *
 *   1. an accept reads an invite that is still valid,
 *   2. a revoke commits and returns 204,
 *   3. the accept writes the membership from its earlier read.
 *
 * The interleaving is forced, never timed. A second connection holds an
 * uncommitted `UPDATE` on the invite row:
 *
 *   - an accept that serializes on that row BLOCKS until the update commits,
 *     then sees the revocation and answers 404;
 *   - an accept that does not serialize runs to completion first and joins.
 *
 * The assertion "no membership once the revocation committed" is therefore
 * deterministic: it fails on a non-serialized implementation and passes on a
 * serialized one, without any sleep that hopes to hit a window.
 */

const connectionString = process.env.DATABASE_URL;

async function createClient(): Promise<PrismaClient | null> {
  if (!connectionString) {
    return null;
  }

  try {
    const prisma = createPrismaClient(connectionString);

    await prisma.$queryRaw`SELECT 1`;

    return prisma;
  } catch {
    return null;
  }
}

const prisma = await createClient();

describe.skipIf(prisma === null)(
  'invite acceptance vs revocation (PostgreSQL integration)',
  () => {
    const client = () => prisma as PrismaClient;
    const groups = new PrismaGroupStore(client);
    const invites = new PrismaInviteStore(client);
    const users = new PrismaUserRepository(client);
    const service = new InvitesService({
      groups,
      invites,
      users,
      clock: systemClock,
    });

    afterAll(async () => {
      const created = await client().user.findMany({
        where: { email: { startsWith: 'it-accept-' } },
        select: { id: true },
      });
      const ids = created.map((user) => user.id);

      await client().group.deleteMany({ where: { ownerId: { in: ids } } });
      await client().user.deleteMany({ where: { id: { in: ids } } });
      await client().$disconnect();
    });

    function newUser() {
      return users.create({
        email: `it-accept-${randomUUID()}@example.com`,
        displayName: 'Integration',
        passwordHash: 'aa:bb',
      });
    }

    async function newGroupWithInvite() {
      const owner = await newUser();
      const group = await groups.create({
        name: 'Trip',
        totalBudgetVnd: 1_000_000,
        ownerId: owner.id,
      });
      const token = randomUUID().replaceAll('-', '').padEnd(43, 'a');
      const invite = await invites.create({
        groupId: group.id,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      });

      return { groupId: group.id, inviteId: invite.id, token };
    }

    /** True while any backend of this database waits for a lock. */
    async function someoneWaitsForALock(): Promise<boolean> {
      const rows = await client().$queryRaw<Array<{ count: bigint }>>`
        SELECT count(*)::bigint AS count
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND wait_event_type = 'Lock'
      `;

      return Number(rows[0]?.count ?? 0) > 0;
    }

    /**
     * Runs `accept` while an uncommitted revocation is held on another
     * connection. The revocation commits as soon as the accept blocks on the
     * invite row or finishes.
     *
     * `blocked` means the accept waited for the revocation, i.e. it
     * serialized against it.
     */
    async function acceptWhileRevoking(
      inviteId: string,
      accept: () => Promise<unknown>,
    ): Promise<{ blocked: boolean; error: unknown }> {
      const revoker = new Client({ connectionString });

      await revoker.connect();
      await revoker.query('BEGIN');
      await revoker.query(
        'UPDATE "GroupInvite" SET "revokedAt" = now() WHERE id = $1',
        [inviteId],
      );

      let error: unknown = undefined;
      let settled = false;

      const acceptance = accept().then(
        () => undefined,
        (caught: unknown) => {
          error = caught;
        },
      );
      void acceptance.then(() => {
        settled = true;
      });

      let blocked = false;

      // Poll the real lock state of the database, not a guessed delay.
      for (let attempt = 0; attempt < 600 && !settled; attempt += 1) {
        if (await someoneWaitsForALock()) {
          blocked = true;
          break;
        }

        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      await revoker.query('COMMIT');
      await revoker.end();
      await acceptance;

      return { blocked, error };
    }

    it('PIA-01: an accept that has not passed the serialization point cannot join after a revoke commits', async () => {
      const { groupId, inviteId, token } = await newGroupWithInvite();
      const joiner = await newUser();

      const { blocked, error } = await acceptWhileRevoking(inviteId, () =>
        service.acceptInvite(joiner.id, token, { hasBody: false }),
      );

      const member = await client().groupMember.findUnique({
        where: { groupId_userId: { groupId, userId: joiner.id } },
      });

      expect(blocked).toBe(true);
      expect(error).toBeInstanceOf(Error);
      expect(member).toBeNull();
    });

    it('PIA-02: a valid invite is accepted and creates an active member', async () => {
      const { groupId, token } = await newGroupWithInvite();
      const joiner = await newUser();

      await service.acceptInvite(joiner.id, token, { hasBody: false });

      const member = await client().groupMember.findUnique({
        where: { groupId_userId: { groupId, userId: joiner.id } },
      });

      expect(member).toMatchObject({ role: 'member', status: 'active' });
    });

    it('PIA-03: a revoked invite is refused and creates nobody', async () => {
      const { groupId, inviteId, token } = await newGroupWithInvite();
      const owner = (await client().group.findUnique({
        where: { id: groupId },
        select: { ownerId: true },
      })) as { ownerId: string };
      const joiner = await newUser();

      await service.revokeInvite(owner.ownerId, groupId, inviteId);

      await expect(
        service.acceptInvite(joiner.id, token, { hasBody: false }),
      ).rejects.toMatchObject({ status: 404, type: 'invite-not-found' });

      await expect(
        client().groupMember.findUnique({
          where: { groupId_userId: { groupId, userId: joiner.id } },
        }),
      ).resolves.toBeNull();
    });

    it('PIA-04: an expired invite is refused and creates nobody', async () => {
      const owner = await newUser();
      const group = await groups.create({
        name: 'Trip',
        totalBudgetVnd: 1_000_000,
        ownerId: owner.id,
      });
      const token = randomUUID().replaceAll('-', '').padEnd(43, 'b');

      await invites.create({
        groupId: group.id,
        tokenHash: hashInviteToken(token),
        expiresAt: new Date(Date.now() - 1_000),
      });

      const joiner = await newUser();

      await expect(
        service.acceptInvite(joiner.id, token, { hasBody: false }),
      ).rejects.toMatchObject({ status: 404, type: 'invite-not-found' });

      await expect(
        client().groupMember.findUnique({
          where: { groupId_userId: { groupId: group.id, userId: joiner.id } },
        }),
      ).resolves.toBeNull();
    });
  },
);
