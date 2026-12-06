import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import 'dotenv/config';
import { parseDataset } from './dataset-parser.js';
import { importDataset } from './dataset-importer.js';
import { PrismaImportTarget } from '../repositories/prisma-import-target.js';
import { createPrismaClient } from '../repositories/prisma-client.js';

/**
 * The dataset importer.
 *
 * Usage:
 *
 * ```
 * npm run import:dataset --workspace=api
 * npm run import:dataset --workspace=api -- <path-to-dataset-folder>
 * ```
 *
 * The importer is idempotent: running it again with the same dataset leaves
 * the database unchanged and reports every record as `unchanged`.
 */

/**
 * Finds the shared dataset folder by walking up from this file.
 *
 * The dataset lives at the repository root, but this script is executed both
 * from `src/` (through the test runner) and from `dist/` (after a build), so
 * the folder is located rather than hard-coded.
 */
function findDefaultDatasetPath(): string {
  let current = import.meta.dirname;

  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = path.resolve(current, 'atp-data-export');

    if (existsSync(path.join(candidate, 'places.json'))) {
      return candidate;
    }

    const parent = path.dirname(current);

    if (parent === current) {
      break;
    }

    current = parent;
  }

  throw new Error(
    'Could not locate the "atp-data-export" dataset folder. Pass its path as the first argument.',
  );
}

async function readJson(filePath: string): Promise<unknown> {
  const content = await readFile(filePath, 'utf8');

  return JSON.parse(content) as unknown;
}

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error('Missing required configuration: DATABASE_URL');
  }

  const datasetPath = process.argv[2] ?? findDefaultDatasetPath();

  const rawPlaces = await readJson(path.join(datasetPath, 'places.json'));
  const rawMenuItems = await readJson(
    path.join(datasetPath, 'menu_items.json'),
  );

  const dataset = parseDataset(rawPlaces, rawMenuItems);

  const prisma = createPrismaClient(connectionString);

  try {
    const target = new PrismaImportTarget(prisma);
    const result = await importDataset(target, dataset);

    const report = result.report;

    console.log(
      `Places: ${report.totalPlaces} (inserted ${report.places.inserted}, updated ${report.places.updated}, unchanged ${report.places.unchanged}, deleted ${report.places.deleted})`,
    );
    console.log(
      `Menu items: ${report.totalMenuItems} (inserted ${report.menuItems.inserted}, updated ${report.menuItems.updated}, unchanged ${report.menuItems.unchanged}, deleted ${report.menuItems.deleted})`,
    );
    console.log(
      `Opening periods: ${report.openingPeriods.inserted + report.openingPeriods.updated + report.openingPeriods.unchanged + report.openingPeriods.deleted} (inserted ${report.openingPeriods.inserted}, updated ${report.openingPeriods.updated}, unchanged ${report.openingPeriods.unchanged}, deleted ${report.openingPeriods.deleted})`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

await main();
