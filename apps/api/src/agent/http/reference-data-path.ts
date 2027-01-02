import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/**
 * Locates the tracked repository `data/` folder for the agent's reference files
 * (`weather.json`, `travel_time_matrix.json`).
 *
 * Resolution walks up from this module's own directory (`import.meta.dirname`),
 * never from `process.cwd()`, so it is identical in `src/` under Vitest, in
 * `dist/` after a build, and across platforms (Windows and Linux CI). An
 * explicit `DATA_DIR` still wins for deployments that mount data elsewhere.
 * A missing or malformed file is never replaced by a fallback folder: it must
 * fail loudly enough for the caller to report `NO_DATA` rather than read an
 * unrelated copy.
 */

const DATASET_FOLDER = 'data';
const MAX_WALK_UP = 8;

/**
 * Finds the tracked repository `data/` folder by walking up from
 * `startDir` (defaults to this file's directory).
 *
 * @throws when no ancestor contains `data/weather.json`; the message names
 * the tracked folder and the explicit `DATA_DIR` escape hatch.
 */
export function findReferenceDataDir(
  startDir: string = import.meta.dirname,
): string {
  let current = resolve(startDir);

  for (let depth = 0; depth < MAX_WALK_UP; depth += 1) {
    const candidate = resolve(current, DATASET_FOLDER);

    if (existsSync(join(candidate, 'weather.json'))) {
      return candidate;
    }

    const parent = dirname(current);

    if (parent === current) {
      break;
    }

    current = parent;
  }

  throw new Error(
    `Could not locate the tracked "${DATASET_FOLDER}/weather.json" data folder. ` +
      'Set DATA_DIR to its path explicitly.',
  );
}

/**
 * The reference-data directory for one process: `DATA_DIR` when provided,
 * otherwise the tracked repository `data/` folder resolved from this module.
 */
export function defaultReferenceDataDir(): string {
  const explicit = process.env.DATA_DIR?.trim();

  return explicit ? resolve(explicit) : findReferenceDataDir();
}
