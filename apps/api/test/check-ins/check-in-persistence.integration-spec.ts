import { randomUUID } from 'node:crypto';

import { PrismaUserRepository } from '../../src/auth/users/prisma-user.repository.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  PrismaCheckInRepository,
  PrismaPlaceReviewRepository,
} from '../../src/check-ins/prisma-check-in.repository.js';

/**
 * Visits and reviews, persisted in PostgreSQL.
 *
 * Every other check-in test runs on the in-memory repository, so it cannot
 * tell a real database write from a value kept in an object. This spec writes
 * with one repository instance and reads with a brand new one, which is only
 * possible if the data is in PostgreSQL. It also exercises the rules only the
 * database can prove: the composite primary key makes a repeated check-in a
 * single row, the foreign keys refuse a place or a member that does not exist,
 * a deleted member takes their visits and reviews with them, and a review row
 * has no column that could assert eligibility on its own.
 *
 * Skipped when `DATABASE_URL` is not set or the database cannot be reached.
 * Every member it creates has an email starting with `it-visit-`, and they are
 * deleted at the end (their visits and reviews cascade).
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
  'visits and reviews (PostgreSQL integration)',
  () => {
    const client = () => prisma as PrismaClient;

    // Two independent repository instances over the same database.
    const writingVisits = new PrismaCheckInRepository(client);
    const readingVisits = new PrismaCheckInRepository(client);
    const writingReviews = new PrismaPlaceReviewRepository(client);
    const readingReviews = new PrismaPlaceReviewRepository(client);
    const users = new PrismaUserRepository(client);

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
        where: { email: { startsWith: 'it-visit-' } },
        select: { id: true },
      });

      await client().user.deleteMany({
        where: { id: { in: created.map((user) => user.id) } },
      });
      await client().$disconnect();
    });

    const newUser = () =>
      users.create({
        email: `it-visit-${randomUUID()}@example.com`,
        displayName: 'Integration',
        passwordHash: 'aa:bb',
      });

    it('VPI-01: a visit written by one repository is read by a new one', async () => {
      const member = await newUser();

      await writingVisits.checkIn(member.id, placeId);

      const read = await readingVisits.list(member.id);

      expect(read).toHaveLength(1);
      expect(read[0]).toMatchObject({ placeId });
      expect(typeof read[0].name).toBe('string');
      expect(typeof read[0].lat).toBe('number');
    });

    it('VPI-02: checking in twice leaves exactly one row and the first time', async () => {
      const member = await newUser();

      const first = await writingVisits.checkIn(member.id, placeId);
      const second = await writingVisits.checkIn(member.id, placeId);

      // The database enforces it, not a check in the application.
      expect(
        await client().checkIn.count({ where: { userId: member.id } }),
      ).toBe(1);
      expect(second.checkedInAt).toBe(first.checkedInAt);
    });

    it('VPI-03: two members visiting one place keep separate rows', async () => {
      const mai = await newUser();
      const minh = await newUser();

      await writingVisits.checkIn(mai.id, placeId);
      await writingVisits.checkIn(minh.id, placeId);

      expect(await readingVisits.list(mai.id)).toHaveLength(1);
      expect(await readingVisits.list(minh.id)).toHaveLength(1);
      expect(
        await client().checkIn.count({ where: { placeId } }),
      ).toBeGreaterThanOrEqual(2);
    });

    it('VPI-04: a visit of a member is invisible to another member', async () => {
      const mai = await newUser();
      const minh = await newUser();

      await writingVisits.checkIn(mai.id, placeId);

      expect(await readingVisits.has(minh.id, placeId)).toBe(false);
      expect(await readingVisits.find(minh.id, placeId)).toBeNull();
      expect(await readingVisits.list(minh.id)).toHaveLength(0);

      // And the other member cannot remove it.
      expect(await writingVisits.remove(minh.id, placeId)).toBe(false);
      expect(await readingVisits.has(mai.id, placeId)).toBe(true);
    });

    it('VPI-05: a review is stored and updated in place', async () => {
      const member = await newUser();

      await writingVisits.checkIn(member.id, placeId);
      await writingReviews.upsert(member.id, placeId, 4);

      const first = await readingReviews.find(member.id, placeId);
      expect(first?.rating).toBe(4);

      await writingReviews.upsert(member.id, placeId, 2);

      const second = await readingReviews.find(member.id, placeId);
      expect(second?.rating).toBe(2);
      expect(
        await client().placeReview.count({ where: { userId: member.id } }),
      ).toBe(1);
    });

    it('VPI-06: a review of another member is invisible and unremovable', async () => {
      const mai = await newUser();
      const minh = await newUser();

      await writingVisits.checkIn(mai.id, placeId);
      await writingReviews.upsert(mai.id, placeId, 5);

      expect(await readingReviews.find(minh.id, placeId)).toBeNull();
      expect(await readingReviews.list(minh.id)).toHaveLength(0);
      expect(await writingReviews.remove(minh.id, placeId)).toBe(false);
      expect((await readingReviews.find(mai.id, placeId))?.rating).toBe(5);
    });

    it('VPI-07: deleting a member removes their visits and reviews', async () => {
      const member = await newUser();

      await writingVisits.checkIn(member.id, placeId);
      await writingVisits.checkIn(member.id, otherPlaceId);
      await writingReviews.upsert(member.id, placeId, 3);

      await client().user.delete({ where: { id: member.id } });

      expect(
        await client().checkIn.count({ where: { userId: member.id } }),
      ).toBe(0);
      expect(
        await client().placeReview.count({ where: { userId: member.id } }),
      ).toBe(0);
    });

    it('VPI-08: a visit of an unknown place is refused by the foreign key', async () => {
      const member = await newUser();

      await expect(
        writingVisits.checkIn(member.id, 'p000-not-a-real-place'),
      ).rejects.toThrow();
    });

    it('VPI-09: the review table stores no eligibility claim', async () => {
      // The columns are the argument: a review row has nothing that could
      // assert eligibility by itself, which is exactly why the service must be
      // the gate that reads CheckIn before writing.
      const columns = await client().$queryRaw<
        { column_name: string }[]
      >`SELECT column_name FROM information_schema.columns WHERE table_name = 'PlaceReview'`;
      const names = columns.map((column) => column.column_name);

      expect(names).not.toContain('checkedIn');
      expect(names.sort()).toEqual(
        ['createdAt', 'placeId', 'rating', 'updatedAt', 'userId'].sort(),
      );
    });
  },
);
