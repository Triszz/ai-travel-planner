import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { parseDataset } from '../../src/places/importer/dataset-parser.js';
import { importDataset } from '../../src/places/importer/dataset-importer.js';
import { PrismaImportTarget } from '../../src/places/repositories/prisma-import-target.js';

/**
 * Import idempotency (PostgreSQL integration).
 *
 * Runs the real dataset import twice against the real database and checks
 * that the second run changes nothing: no duplicated place or menu item, and
 * no price lost. It asserts the dataset is already imported (the audit's
 * 150 places, 602 menu items) instead of importing it as a side effect.
 *
 * Skipped when `DATABASE_URL` is not set or the database cannot be reached.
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

/**
 * The versioned dataset, resolved the same way the application resolves it
 * (`plans.module.ts`, `agent.module.ts`): `DATA_DIR` if set, otherwise `data/`
 * at the repository root. `data/` is the tracked source of truth
 * (`docs/DATA-VERSION.md`); the older `atp-data-export/` export is untracked and
 * absent from a fresh clone, which made this spec fail with ENOENT in CI.
 */
const datasetPath =
  process.env.DATA_DIR ?? path.resolve(process.cwd(), '..', '..', 'data');

async function readJson(filePath: string): Promise<unknown> {
  return JSON.parse(await readFile(filePath, 'utf8')) as unknown;
}

describe.skipIf(prisma === null)(
  'dataset import idempotency (PostgreSQL integration)',
  () => {
    const client = () => prisma as PrismaClient;

    it('IMP-01: a repeated import creates no duplicate and keeps every price', async () => {
      const dataset = parseDataset(
        await readJson(path.join(datasetPath, 'places.json')),
        await readJson(path.join(datasetPath, 'menu_items.json')),
      );

      const before = {
        places: await client().place.count(),
        menuItems: await client().menuItem.count(),
      };

      // The dataset is already imported: this is a check, not an import.
      expect(before.places).toBe(dataset.places.length);
      expect(before.menuItems).toBe(dataset.menuItems.length);

      const pricesBefore = await client().menuItem.findMany({
        orderBy: { itemId: 'asc' },
        select: { itemId: true, priceVnd: true },
      });

      const result = await importDataset(
        new PrismaImportTarget(client()),
        dataset,
      );

      // Every record is unchanged on the second run.
      expect(result.report.places.inserted).toBe(0);
      expect(result.report.places.updated).toBe(0);
      expect(result.report.places.deleted).toBe(0);
      expect(result.report.menuItems.inserted).toBe(0);
      expect(result.report.menuItems.updated).toBe(0);
      expect(result.report.menuItems.deleted).toBe(0);
      expect(result.report.menuItems.unchanged).toBe(dataset.menuItems.length);

      const after = {
        places: await client().place.count(),
        menuItems: await client().menuItem.count(),
      };

      expect(after).toEqual(before);

      const pricesAfter = await client().menuItem.findMany({
        orderBy: { itemId: 'asc' },
        select: { itemId: true, priceVnd: true },
      });

      // No price was overwritten or lost.
      expect(pricesAfter).toEqual(pricesBefore);
    });

    it('IMP-02: every persisted menu item has a valid integer VND price', async () => {
      const invalid = await client().menuItem.count({
        where: { priceVnd: { lt: 0 } },
      });

      expect(invalid).toBe(0);

      const rows = await client().menuItem.findMany({
        select: { itemId: true, priceVnd: true, placeId: true },
      });

      for (const row of rows) {
        expect(Number.isSafeInteger(row.priceVnd)).toBe(true);
      }

      // Item ids are unique and every item belongs to a known place.
      expect(new Set(rows.map((row) => row.itemId)).size).toBe(rows.length);

      const placeIds = new Set(
        (await client().place.findMany({ select: { id: true } })).map(
          (place: { id: string }) => place.id,
        ),
      );

      for (const row of rows) {
        expect(placeIds.has(row.placeId)).toBe(true);
      }
    });
  },
);
