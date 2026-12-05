import { describe, expect, it } from 'vitest';

import type { MenuItem, Place } from '../../src/places/domain/place.js';
import { importDataset } from '../../src/places/importer/dataset-importer.js';
import { createPrismaClient } from '../../src/places/repositories/prisma-client.js';
import { PrismaImportTarget } from '../../src/places/repositories/prisma-import-target.js';

/**
 * The importer integration test against a real PostgreSQL database.
 *
 * It verifies the behaviour that only the database can prove: that a failed
 * import rolls every write back, that stale records are removed, and that an
 * empty dataset is handled correctly.
 *
 * The test is skipped when `DATABASE_URL` is not set or the database cannot be
 * reached, so the ordinary test run never depends on Docker. To run it:
 *
 * ```
 * docker compose up -d postgres
 * DATABASE_URL=postgresql://<user>:<password>@127.0.0.1:<port>/<database> \
 *   npm run test:integration --workspace=api
 * ```
 *
 * The role needs the right to create a database (`CREATEDB`), because the
 * test creates its own isolated database.
 *
 * **Isolation.** The importer rewrites the whole store, and one of the cases
 * deliberately imports an empty dataset. The test therefore creates its own
 * database, runs everything there and drops it again. It never touches the
 * database of `DATABASE_URL`, so it cannot disturb the imported dataset that
 * the other integration tests read.
 */

const connectionString = process.env.DATABASE_URL;

/** The isolated database the test owns. It is created and dropped by the test. */
const TEST_DATABASE = 'atp_import_test';

async function isDatabaseReachable(): Promise<boolean> {
  if (!connectionString) {
    return false;
  }

  try {
    const prisma = createPrismaClient(connectionString);

    try {
      await prisma.$queryRaw`SELECT 1`;

      return true;
    } finally {
      await prisma.$disconnect();
    }
  } catch {
    return false;
  }
}

const reachable = await isDatabaseReachable();

/**
 * The connection string of the isolated database.
 *
 * The database name is replaced, everything else (host, port, user, password)
 * is taken from `DATABASE_URL`.
 */
function isolatedConnectionString(): string {
  const url = new URL(connectionString as string);

  url.pathname = `/${TEST_DATABASE}`;

  return url.toString();
}

/** Builds a place with the given opening periods. */
function buildPlace(
  id: string,
  periods: readonly { startMinute: number; endMinute: number }[] = [
    { startMinute: 600, endMinute: 1020 },
  ],
): Place {
  return {
    id,
    name: `Place ${id}`,
    nameEn: null,
    category: 'museum',
    categoryVi: 'Bảo tàng',
    district: 'Quận 3',
    address: '28 Võ Văn Tần, Quận 3, TP.HCM',
    lat: 10.7795,
    lon: 106.692,
    coordPrecision: 'poi',
    description: 'Mô tả',
    indoorOutdoor: 'indoor',
    ticketPriceVnd: 60000,
    priceLevel: 2,
    typicalDurationMin: 120,
    openingHours: {
      mon: periods.map((period) => ({ ...period })),
      tue: [],
      wed: [],
      thu: [],
      fri: [],
      sat: [],
      sun: [],
    },
    openingHoursNote: null,
    interests: ['history'],
    sources: [{ url: 'https://example.org', covers: ['hours'] }],
  };
}

/** Builds a menu item. */
function buildMenuItem(itemId: string, placeId: string): MenuItem {
  return {
    itemId,
    placeId,
    name: 'Vé thông thường',
    kind: 'ticket',
    priceVnd: 60000,
  };
}

describe.skipIf(!reachable)(
  'PrismaImportTarget (PostgreSQL integration)',
  () => {
    /** The client that creates and drops the isolated database. */
    const admin = createPrismaClient(connectionString as string);

    /** The client the importer uses. It only sees the isolated database. */
    const prisma = createPrismaClient(isolatedConnectionString());

    /**
     * Creates the isolated database and the three tables the importer needs.
     *
     * The tables mirror the shape of the Prisma migration, so the importer
     * behaves exactly as it does against the migrated schema.
     */
    async function createDatabase(): Promise<void> {
      await admin.$executeRawUnsafe(
        `DROP DATABASE IF EXISTS ${TEST_DATABASE} WITH (FORCE)`,
      );
      await admin.$executeRawUnsafe(`CREATE DATABASE ${TEST_DATABASE}`);

      await prisma.$executeRawUnsafe(`
      CREATE TABLE "Place" (
        id TEXT NOT NULL PRIMARY KEY,
        name TEXT NOT NULL,
        "nameEn" TEXT,
        category TEXT NOT NULL,
        "categoryVi" TEXT NOT NULL,
        district TEXT NOT NULL,
        address TEXT NOT NULL,
        lat DOUBLE PRECISION NOT NULL,
        lon DOUBLE PRECISION NOT NULL,
        "coordPrecision" TEXT NOT NULL,
        description TEXT NOT NULL,
        "indoorOutdoor" TEXT NOT NULL,
        "ticketPriceVnd" INTEGER NOT NULL,
        "priceLevel" INTEGER NOT NULL,
        "typicalDurationMin" INTEGER NOT NULL,
        "openingHoursNote" TEXT,
        interests TEXT[],
        sources JSONB NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);

      await prisma.$executeRawUnsafe(`
      CREATE TABLE "PlaceOpeningPeriod" (
        id SERIAL NOT NULL PRIMARY KEY,
        "placeId" TEXT NOT NULL,
        weekday INTEGER NOT NULL,
        "startMinute" INTEGER NOT NULL,
        "endMinute" INTEGER NOT NULL,
        CONSTRAINT "PlaceOpeningPeriod_placeId_fkey"
          FOREIGN KEY ("placeId") REFERENCES "Place"(id)
          ON DELETE CASCADE
      )
    `);

      await prisma.$executeRawUnsafe(`
      CREATE TABLE "MenuItem" (
        "itemId" TEXT NOT NULL PRIMARY KEY,
        "placeId" TEXT NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        "priceVnd" INTEGER NOT NULL,
        CONSTRAINT "MenuItem_placeId_fkey"
          FOREIGN KEY ("placeId") REFERENCES "Place"(id)
          ON DELETE CASCADE
      )
    `);
    }

    async function count(table: string): Promise<number> {
      const rows = await prisma.$queryRawUnsafe<{ count: bigint }[]>(
        `SELECT count(*)::bigint AS count FROM "${table}"`,
      );

      return Number(rows[0]?.count ?? 0);
    }

    async function placeIds(): Promise<string[]> {
      const rows = await prisma.$queryRawUnsafe<{ id: string }[]>(
        `SELECT id FROM "Place" ORDER BY id`,
      );

      return rows.map((row) => row.id);
    }

    async function periodRows(): Promise<
      { startMinute: number; endMinute: number }[]
    > {
      const rows = await prisma.$queryRawUnsafe<
        { startMinute: number; endMinute: number }[]
      >(
        `SELECT "startMinute", "endMinute" FROM "PlaceOpeningPeriod" ORDER BY id`,
      );

      return rows;
    }

    beforeAll(async () => {
      await createDatabase();
    });

    afterAll(async () => {
      await prisma.$disconnect();
      await admin.$executeRawUnsafe(
        `DROP DATABASE IF EXISTS ${TEST_DATABASE} WITH (FORCE)`,
      );
      await admin.$disconnect();
    });

    it('writes places, opening periods and menu items', async () => {
      const target = new PrismaImportTarget(prisma);

      await importDataset(target, {
        places: [buildPlace('t001')],
        menuItems: [buildMenuItem('t001-m1', 't001')],
      });

      await expect(count('Place')).resolves.toBe(1);
      await expect(count('PlaceOpeningPeriod')).resolves.toBe(1);
      await expect(count('MenuItem')).resolves.toBe(1);
    });

    it('is idempotent when the same dataset is imported twice', async () => {
      const target = new PrismaImportTarget(prisma);

      const dataset = {
        places: [buildPlace('t001')],
        menuItems: [buildMenuItem('t001-m1', 't001')],
      };

      await importDataset(target, dataset);

      const second = await importDataset(target, dataset);

      expect(second.report.places.inserted).toBe(0);
      expect(second.report.places.updated).toBe(0);
      expect(second.report.places.unchanged).toBe(1);
      expect(second.report.menuItems.inserted).toBe(0);
      expect(second.report.menuItems.updated).toBe(0);
      expect(second.report.menuItems.unchanged).toBe(1);
      expect(second.report.openingPeriods.inserted).toBe(0);
      expect(second.report.openingPeriods.updated).toBe(0);
      expect(second.report.openingPeriods.unchanged).toBe(1);
      expect(second.report.openingPeriods.deleted).toBe(0);

      await expect(count('Place')).resolves.toBe(1);
      await expect(count('PlaceOpeningPeriod')).resolves.toBe(1);
      await expect(count('MenuItem')).resolves.toBe(1);
    });

    it('removes the stale places, periods and menu items of a removed place', async () => {
      const target = new PrismaImportTarget(prisma);

      await importDataset(target, {
        places: [buildPlace('t001'), buildPlace('t002')],
        menuItems: [
          buildMenuItem('t001-m1', 't001'),
          buildMenuItem('t002-m1', 't002'),
        ],
      });

      await expect(count('Place')).resolves.toBe(2);
      await expect(count('PlaceOpeningPeriod')).resolves.toBe(2);
      await expect(count('MenuItem')).resolves.toBe(2);

      // `t002` disappeared upstream.
      await importDataset(target, {
        places: [buildPlace('t001')],
        menuItems: [buildMenuItem('t001-m1', 't001')],
      });

      await expect(count('Place')).resolves.toBe(1);
      await expect(count('PlaceOpeningPeriod')).resolves.toBe(1);
      await expect(count('MenuItem')).resolves.toBe(1);

      await expect(placeIds()).resolves.toEqual(['t001']);
    });

    it('removes every record when the dataset is empty', async () => {
      const target = new PrismaImportTarget(prisma);

      await importDataset(target, {
        places: [buildPlace('t001'), buildPlace('t002')],
        menuItems: [buildMenuItem('t001-m1', 't001')],
      });

      await expect(count('Place')).resolves.toBe(2);

      // An empty dataset must clear the store. This is the case where the
      // `notIn: []` semantics of Prisma matter.
      await importDataset(target, { places: [], menuItems: [] });

      await expect(count('Place')).resolves.toBe(0);
      await expect(count('PlaceOpeningPeriod')).resolves.toBe(0);
      await expect(count('MenuItem')).resolves.toBe(0);
    });

    it('rolls every write back when the import fails', async () => {
      const target = new PrismaImportTarget(prisma);

      await importDataset(target, {
        places: [buildPlace('t001')],
        menuItems: [buildMenuItem('t001-m1', 't001')],
      });

      const before = {
        places: await count('Place'),
        periods: await count('PlaceOpeningPeriod'),
        menuItems: await count('MenuItem'),
      };

      const beforeRows = await prisma.$queryRawUnsafe<
        { name: string; ticketPriceVnd: number }[]
      >(`SELECT name, "ticketPriceVnd" FROM "Place" WHERE id = 't001'`);

      // A menu item whose `placeId` does not exist violates the foreign key, so
      // the transaction must fail and roll back every write.
      await expect(
        importDataset(target, {
          places: [buildPlace('t001'), buildPlace('t002')],
          menuItems: [
            buildMenuItem('t001-m1', 't001'),
            buildMenuItem('t002-m1', 't999'),
          ],
        }),
      ).rejects.toThrow();

      // The place that was imported before the failure is unchanged.
      const afterRows = await prisma.$queryRawUnsafe<
        { name: string; ticketPriceVnd: number }[]
      >(`SELECT name, "ticketPriceVnd" FROM "Place" WHERE id = 't001'`);

      expect(afterRows[0]?.name).toBe(beforeRows[0]?.name);
      expect(afterRows[0]?.ticketPriceVnd).toBe(beforeRows[0]?.ticketPriceVnd);

      // No partial new record remains: `t002` was never written, and the
      // opening periods were not rewritten either.
      await expect(count('Place')).resolves.toBe(before.places);
      await expect(count('PlaceOpeningPeriod')).resolves.toBe(before.periods);
      await expect(count('MenuItem')).resolves.toBe(before.menuItems);

      await expect(placeIds()).resolves.toEqual(['t001']);
    });

    it('rolls back the rewritten opening periods when the import fails', async () => {
      const target = new PrismaImportTarget(prisma);

      await importDataset(target, {
        places: [buildPlace('t001')],
        menuItems: [],
      });

      await expect(
        importDataset(target, {
          places: [
            buildPlace('t001', [
              { startMinute: 540, endMinute: 1080 },
              { startMinute: 1140, endMinute: 1320 },
            ]),
          ],
          menuItems: [buildMenuItem('t001-m1', 't999')],
        }),
      ).rejects.toThrow();

      // The original single period is intact, not the two new ones.
      await expect(periodRows()).resolves.toEqual([
        { startMinute: 600, endMinute: 1020 },
      ]);
    });
  },
);
