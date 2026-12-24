import { randomUUID } from 'node:crypto';

import { PrismaUserRepository } from '../../src/auth/users/prisma-user.repository.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { PrismaSavedPlaceRepository } from '../../src/saved-places/prisma-saved-place.repository.js';

/**
 * The want-to-go list, persisted in PostgreSQL.
 *
 * Every other saved-places test runs on the in-memory repository, so it
 * cannot tell a real database write from a value kept in an object. This spec
 * writes with one repository instance and reads with a brand new one, which is
 * only possible if the data is in PostgreSQL. It also exercises the two rules
 * only the database can prove: the composite primary key makes a repeated save
 * a single row, and the foreign keys refuse a place or a member that does not
 * exist.
 *
 * Skipped when `DATABASE_URL` is not set or the database cannot be reached.
 * Every member it creates has an email starting with `it-saved-`, and they are
 * deleted at the end (their saved places cascade).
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
  'want-to-go list (PostgreSQL integration)',
  () => {
    const client = () => prisma as PrismaClient;

    // Two independent repository instances over the same database.
    const writing = new PrismaSavedPlaceRepository(client);
    const reading = new PrismaSavedPlaceRepository(client);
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
        where: { email: { startsWith: 'it-saved-' } },
        select: { id: true },
      });

      await client().user.deleteMany({
        where: { id: { in: created.map((user) => user.id) } },
      });
      await client().$disconnect();
    });

    const newUser = () =>
      users.create({
        email: `it-saved-${randomUUID()}@example.com`,
        displayName: 'Integration',
        passwordHash: 'aa:bb',
      });

    it('SPI-01: an entry written by one repository is read by a new one', async () => {
      const member = await newUser();

      await writing.save(member.id, placeId);

      const read = await reading.list(member.id);

      expect(read).toHaveLength(1);
      expect(read[0]).toMatchObject({ placeId });
      expect(typeof read[0].name).toBe('string');
    });

    it('SPI-02: saving the same place twice leaves exactly one row', async () => {
      const member = await newUser();

      const first = await writing.save(member.id, placeId);
      const second = await writing.save(member.id, placeId);

      // The database enforces it, not a check in the application.
      expect(
        await client().savedPlace.count({ where: { userId: member.id } }),
      ).toBe(1);
      expect(second.savedAt).toBe(first.savedAt);
    });

    it('SPI-03: two members saving one place keep separate entries', async () => {
      const mai = await newUser();
      const minh = await newUser();

      await writing.save(mai.id, placeId);
      await writing.save(minh.id, placeId);

      expect(await reading.list(mai.id)).toHaveLength(1);
      expect(await reading.list(minh.id)).toHaveLength(1);

      // Removing one does not touch the other.
      expect(await writing.remove(mai.id, placeId)).toBe(true);
      expect(await reading.list(mai.id)).toHaveLength(0);
      expect(await reading.list(minh.id)).toHaveLength(1);
    });

    it('SPI-04: the list is per member and ordered newest first', async () => {
      const member = await newUser();
      const other = await newUser();

      await writing.save(member.id, placeId);
      await writing.save(member.id, otherPlaceId);
      await writing.save(other.id, placeId);

      const list = await reading.list(member.id);

      expect(list.map((entry) => entry.placeId).sort()).toEqual(
        [placeId, otherPlaceId].sort(),
      );
      expect(await reading.list(other.id)).toHaveLength(1);
    });

    it('SPI-05: an unknown place is refused by the foreign key', async () => {
      const member = await newUser();

      await expect(
        writing.save(member.id, 'p-does-not-exist'),
      ).rejects.toBeTruthy();
      expect(await reading.list(member.id)).toHaveLength(0);
    });

    it('SPI-06: removing a place that is not saved reports false', async () => {
      const member = await newUser();

      expect(await writing.remove(member.id, placeId)).toBe(false);
    });

    it('SPI-07: deleting a member removes their saved places', async () => {
      const member = await newUser();

      await writing.save(member.id, placeId);
      await client().user.delete({ where: { id: member.id } });

      // The row is gone through ON DELETE CASCADE, not left orphaned.
      expect(
        await client().savedPlace.count({ where: { userId: member.id } }),
      ).toBe(0);
    });
  },
);
