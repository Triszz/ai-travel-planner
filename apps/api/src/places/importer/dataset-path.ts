import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * Where the dataset importer reads the shared dataset from (T-A1).
 *
 * The tracked dataset lives in the repository-root `data/` folder
 * (`data/places.json`, `data/menu_items.json`). The default is located by
 * walking up from this file's own directory, so it works both from `src/`
 * under the test runner and from `dist/` after a build, regardless of the
 * caller's working directory.
 *
 * There is deliberately **no** fallback to any other folder: a fresh clone
 * has only `data/`, and silently preferring a local untracked copy would
 * make imports depend on whoever runs them.
 */

const DATASET_FOLDER = 'data';
const MAX_WALK_UP = 8;

/**
 * Finds the tracked repository `data/` folder by walking up from
 * `startDir` (defaults to this file's directory).
 *
 * @throws when no ancestor contains `data/places.json`; the message names
 * the tracked folder and the explicit-path escape hatch.
 */
export function findDefaultDatasetPath(
  startDir: string = import.meta.dirname,
): string {
  let current = path.resolve(startDir);

  for (let depth = 0; depth < MAX_WALK_UP; depth += 1) {
    const candidate = path.resolve(current, DATASET_FOLDER);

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
    'Could not locate the tracked "data" dataset folder. ' +
      'Pass its path as the first argument.',
  );
}

/**
 * The dataset folder for one invocation: the caller's explicit path when
 * given (resolved, otherwise unchanged), else the tracked default.
 */
export function resolveDatasetPath(
  explicitPath: string | undefined,
  startDir: string = import.meta.dirname,
): string {
  if (explicitPath !== undefined) {
    return path.resolve(explicitPath);
  }

  return findDefaultDatasetPath(startDir);
}
