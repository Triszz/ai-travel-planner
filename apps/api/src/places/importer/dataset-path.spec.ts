import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { findDefaultDatasetPath, resolveDatasetPath } from './dataset-path.js';

/**
 * T-A1 regression: the importer's default dataset path.
 *
 * The tracked dataset lives in the repository-root `data/` folder. The
 * default resolution must find exactly that folder from the importer's own
 * location (src/ under the test runner, dist/ after a build), must work
 * when no untracked `atp-data-export/` folder exists anywhere, and must
 * never fall back to `atp-data-export/`.
 */

const tempRoots: string[] = [];

function makeTree(withTrackedData: boolean, withExport: boolean): string {
  const root = mkdtempSync(path.join(tmpdir(), 'atp-dataset-path-'));
  tempRoots.push(root);

  if (withTrackedData) {
    mkdirSync(path.join(root, 'data'), { recursive: true });
    writeFileSync(path.join(root, 'data', 'places.json'), '[]');
  }

  if (withExport) {
    mkdirSync(path.join(root, 'atp-data-export'), { recursive: true });
    writeFileSync(path.join(root, 'atp-data-export', 'places.json'), '[]');
  }

  // The importer's own directory inside the fake repository, as it is both
  // under src/ (tests) and under dist/ (built CLI).
  mkdirSync(path.join(root, 'apps', 'api', 'src', 'places', 'importer'), {
    recursive: true,
  });

  return path.join(root, 'apps', 'api', 'src', 'places', 'importer');
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('findDefaultDatasetPath (T-A1)', () => {
  it('DP-01: resolves to the tracked repository data/ folder', () => {
    const startDir = makeTree(true, false);

    expect(findDefaultDatasetPath(startDir)).toBe(
      path.resolve(startDir, '..', '..', '..', '..', '..', 'data'),
    );
  });

  it('DP-02: works when atp-data-export/ is absent everywhere', () => {
    const startDir = makeTree(true, false);

    const resolved = findDefaultDatasetPath(startDir);

    expect(path.basename(resolved)).toBe('data');
    expect(resolved).not.toContain('atp-data-export');
  });

  it('DP-03: prefers tracked data/ even when atp-data-export/ also exists', () => {
    const startDir = makeTree(true, true);

    expect(path.basename(findDefaultDatasetPath(startDir))).toBe('data');
  });

  it('DP-04: never falls back to atp-data-export/ when data/ is absent', () => {
    const startDir = makeTree(false, true);

    expect(() => findDefaultDatasetPath(startDir)).toThrow(/"data"/);
  });

  it('DP-05: throws a clear, actionable error when no data/ folder exists', () => {
    const startDir = makeTree(false, false);

    expect(() => findDefaultDatasetPath(startDir)).toThrow(
      /Could not locate.*data.*Pass its path as the first argument/s,
    );
  });
});

describe('resolveDatasetPath (T-A1)', () => {
  it('DP-06: an explicit path is honored unchanged (resolved)', () => {
    const startDir = makeTree(true, false);
    const explicit = path.join(path.dirname(startDir), 'custom-dataset');

    expect(resolveDatasetPath(explicit, startDir)).toBe(path.resolve(explicit));
  });

  it('DP-07: no explicit path uses the tracked default', () => {
    const startDir = makeTree(true, false);

    expect(resolveDatasetPath(undefined, startDir)).toBe(
      findDefaultDatasetPath(startDir),
    );
  });
});
