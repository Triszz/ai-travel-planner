import { randomUUID } from 'node:crypto';

import { PrismaUserRepository } from '../../src/auth/users/prisma-user.repository.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { PrismaPlanningRunRepository } from '../../src/planning-runs/prisma-planning-run.repository.js';

/**
 * Run ownership, persisted in PostgreSQL.
 *
 * The authorization behind the reporter-safe log rests on one stored fact:
 * which member a run belongs to. This spec proves it is really in the database
 * (written by one repository instance, read by a new one), that a repeated
 * record is a no-op rather than an error, and that ownership is answered per
 * member - the property a guessed run id would otherwise break.
 *
 * Skipped when `DATABASE_URL` is not set or the database cannot be reached.
 * Every member it creates has an email starting with `it-run-`, and they are
 * deleted at the end (their runs cascade).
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
  'planning runs (PostgreSQL integration)',
  () => {
    const client = () => prisma as PrismaClient;

    // Two independent repository instances over the same database.
    const writing = new PrismaPlanningRunRepository(client);
    const reading = new PrismaPlanningRunRepository(client);
    const users = new PrismaUserRepository(client);

    afterAll(async () => {
      const created = await client().user.findMany({
        where: { email: { startsWith: 'it-run-' } },
        select: { id: true },
      });

      await client().user.deleteMany({
        where: { id: { in: created.map((user) => user.id) } },
      });
      await client().$disconnect();
    });

    const newUser = () =>
      users.create({
        email: `it-run-${randomUUID()}@example.com`,
        displayName: 'Integration',
        passwordHash: 'aa:bb',
      });

    const newRun = (ownerId: string, overrides = {}) => ({
      runId: `run-${randomUUID()}`,
      ownerId,
      groupId: null,
      createdAt: new Date(),
      ...overrides,
    });

    it('PRI-R01: a run written by one repository is owned when read by a new one', async () => {
      const member = await newUser();
      const run = newRun(member.id);

      await writing.record(run);

      expect(await reading.isOwnedBy(run.runId, member.id)).toBe(true);
    });

    it('PRI-R02: another member does not own the run, whatever the id', async () => {
      const owner = await newUser();
      const stranger = await newUser();
      const run = newRun(owner.id);

      await writing.record(run);

      expect(await reading.isOwnedBy(run.runId, stranger.id)).toBe(false);
      // An id that was never recorded answers exactly the same way.
      expect(await reading.isOwnedBy(`run-${randomUUID()}`, owner.id)).toBe(
        false,
      );
    });

    it('PRI-R03: recording the same run twice is a no-op, and keeps the first owner', async () => {
      const owner = await newUser();
      const other = await newUser();
      const run = newRun(owner.id);

      await writing.record(run);
      // A second record for the same id must not reassign it.
      await writing.record({ ...run, ownerId: other.id });

      expect(await reading.isOwnedBy(run.runId, owner.id)).toBe(true);
      expect(await reading.isOwnedBy(run.runId, other.id)).toBe(false);
      expect(
        await client().planningRun.count({ where: { id: run.runId } }),
      ).toBe(1);
    });

    it('PRI-R04: deleting a member removes their runs', async () => {
      const member = await newUser();
      const run = newRun(member.id);

      await writing.record(run);
      await client().user.delete({ where: { id: member.id } });

      // Gone through ON DELETE CASCADE, not left orphaned.
      expect(
        await client().planningRun.count({ where: { id: run.runId } }),
      ).toBe(0);
    });
  },
);
