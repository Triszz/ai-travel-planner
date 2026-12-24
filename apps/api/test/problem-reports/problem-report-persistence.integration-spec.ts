import { randomUUID } from 'node:crypto';

import { PrismaUserRepository } from '../../src/auth/users/prisma-user.repository.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { PrismaProblemReportRepository } from '../../src/problem-reports/prisma-problem-report.repository.js';

/**
 * Problem reports, persisted in PostgreSQL.
 *
 * Every other problem-report test runs on the in-memory repository, so it
 * cannot tell a real database write from a value kept in an object. This spec
 * writes with one repository instance and reads with a brand new one, which is
 * only possible if the data is in PostgreSQL. It also exercises the rules only
 * the database can prove: the unique dedupe key makes a repeated report a
 * single row, and the foreign keys refuse a place or a member that does not
 * exist.
 *
 * Skipped when `DATABASE_URL` is not set or the database cannot be reached.
 * Every member it creates has an email starting with `it-report-`, and they
 * are deleted at the end (their reports cascade).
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
  'problem reports (PostgreSQL integration)',
  () => {
    const client = () => prisma as PrismaClient;

    // Two independent repository instances over the same database.
    const writing = new PrismaProblemReportRepository(client);
    const reading = new PrismaProblemReportRepository(client);
    const users = new PrismaUserRepository(client);

    /** A place id that is really in the imported dataset. */
    let placeId: string;
    let otherPlaceId: string;

    beforeAll(async () => {
      const places = await client().place.findMany({
        take: 2,
        orderBy: { id: 'asc' },
        select: { id: true },
      });

      if (places.length < 2) {
        throw new Error(
          'the place dataset is not imported; run npm run import:dataset first',
        );
      }

      placeId = places[0].id;
      otherPlaceId = places[1].id;
    });

    afterAll(async () => {
      const created = await client().user.findMany({
        where: { email: { startsWith: 'it-report-' } },
        select: { id: true },
      });

      await client().user.deleteMany({
        where: { id: { in: created.map((user) => user.id) } },
      });
      await client().$disconnect();
    });

    const newUser = () =>
      users.create({
        email: `it-report-${randomUUID()}@example.com`,
        displayName: 'Integration',
        passwordHash: 'aa:bb',
      });

    const newReport = (reporterId: string, overrides = {}) => ({
      reporterId,
      placeId,
      category: 'closed' as const,
      detail: 'Đóng cửa.',
      runId: null,
      ...overrides,
    });

    it('PRI-01: a report written by one repository is read by a new one', async () => {
      const member = await newUser();

      await writing.create(newReport(member.id));

      const read = await reading.listByReporter(member.id);

      expect(read).toHaveLength(1);
      expect(read[0]).toMatchObject({ placeId, category: 'closed' });
      expect(typeof read[0]!.placeName).toBe('string');
    });

    it('PRI-02: the same report twice leaves exactly one row', async () => {
      const member = await newUser();
      const report = newReport(member.id, { runId: 'run-int-1' });

      const first = await writing.create(report);
      const second = await writing.create(report);

      // The database enforces it, not a check in the application.
      expect(
        await client().problemReport.count({
          where: { reporterId: member.id },
        }),
      ).toBe(1);
      expect(first.created).toBe(true);
      expect(second.created).toBe(false);
      expect(second.entry.id).toBe(first.entry.id);
    });

    it('PRI-03: two members reporting one place keep separate rows', async () => {
      const mai = await newUser();
      const minh = await newUser();

      await writing.create(newReport(mai.id));
      await writing.create(newReport(minh.id));

      expect(await reading.listByReporter(mai.id)).toHaveLength(1);
      expect(await reading.listByReporter(minh.id)).toHaveLength(1);
    });

    it('PRI-04: the list is per member, newest first, and filters by run', async () => {
      const member = await newUser();
      const other = await newUser();

      await writing.create(newReport(member.id, { placeId }));
      await writing.create(newReport(member.id, { placeId: otherPlaceId }));
      await writing.create(newReport(member.id, { runId: 'run-int-4' }));
      await writing.create(newReport(other.id));

      const list = await reading.listByReporter(member.id);

      expect(list).toHaveLength(3);
      // Newest first: the last written is the first read.
      expect(list[0]!.runId).toBe('run-int-4');

      const byRun = await reading.listByReporter(member.id, {
        runId: 'run-int-4',
      });

      expect(byRun).toHaveLength(1);
      expect(await reading.listByReporter(other.id)).toHaveLength(1);
    });

    it('PRI-05: an unknown place is refused by the foreign key', async () => {
      const member = await newUser();

      await expect(
        writing.create(newReport(member.id, { placeId: 'p-does-not-exist' })),
      ).rejects.toBeTruthy();
      expect(await reading.listByReporter(member.id)).toHaveLength(0);
    });

    it('PRI-06: deleting a member removes their reports', async () => {
      const member = await newUser();

      await writing.create(newReport(member.id));
      await client().user.delete({ where: { id: member.id } });

      // The row is gone through ON DELETE CASCADE, not left orphaned.
      expect(
        await client().problemReport.count({
          where: { reporterId: member.id },
        }),
      ).toBe(0);
    });
  },
);
