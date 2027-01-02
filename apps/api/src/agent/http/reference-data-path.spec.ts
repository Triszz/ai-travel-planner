import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createReferenceDataLoader } from './reference-data.js';
import {
  defaultReferenceDataDir,
  findReferenceDataDir,
} from './reference-data-path.js';
import { getWeatherTool } from '../tools/get-weather.tool.js';

/**
 * T-PB-CI-FIX-01 regression: the production reference-data loader must find
 * the tracked `data/weather.json` from its own module location, not from the
 * developer's working directory or a Windows-only path string.
 */

const tempRoots: string[] = [];

function fakeRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'atp-reference-data-'));
  tempRoots.push(root);
  return root;
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('reference data path resolution (T-PB-CI-FIX-01)', () => {
  it('RP-01: finds the tracked data/ folder from this module, independent of cwd', () => {
    const fromApiCwd = defaultReferenceDataDir();
    const otherCwd = fakeRepo();

    const original = process.cwd();
    let fromOtherCwd: string;
    try {
      process.chdir(otherCwd);
      fromOtherCwd = defaultReferenceDataDir();
    } finally {
      process.chdir(original);
    }

    expect(basename(fromApiCwd)).toBe('data');
    expect(fromOtherCwd).toBe(fromApiCwd);
  });

  it('RP-02: resolves the same tracked folder from src/ and from a built dist/ layout', () => {
    const root = fakeRepo();
    const trackedData = join(root, 'data');
    mkdirSync(trackedData, { recursive: true });

    writeFileSync(
      join(trackedData, 'weather.json'),
      JSON.stringify({ days: {} }),
      'utf8',
    );
    writeFileSync(
      join(trackedData, 'travel_time_matrix.json'),
      JSON.stringify({ place_ids: [], minutes: [] }),
      'utf8',
    );

    expect(
      findReferenceDataDir(join(root, 'apps', 'api', 'src', 'agent', 'http')),
    ).toBe(trackedData);
    expect(
      findReferenceDataDir(join(root, 'apps', 'api', 'dist', 'agent', 'http')),
    ).toBe(trackedData);
  });

  it('RP-03: throws an actionable error when no tracked weather.json exists', () => {
    const root = fakeRepo();
    const isolated = join(root, 'apps', 'api', 'src', 'agent', 'http');

    expect(() => findReferenceDataDir(isolated)).toThrow(
      /Could not locate the tracked "data\/weather.json" data folder.*DATA_DIR/s,
    );
  });

  it('RP-04: the production loader loads tracked weather and get_weather agrees with holiday:null', async () => {
    const { weather } = await createReferenceDataLoader(
      defaultReferenceDataDir(),
    )();

    if (!weather) {
      throw new Error('tracked weather.json must load through the factory');
    }

    const tool = getWeatherTool(async () => weather);
    expect(
      await tool.run({ date: '2026-12-14' }, { userId: 'u1', groupId: null }),
    ).toMatchObject({ ok: true, data: { date: '2026-12-14', holiday: null } });
  });

  it('RP-05: a missing weather.json fails with NO_DATA, not silent empty weather', async () => {
    const root = fakeRepo();
    const directory = join(root, 'data');
    mkdirSync(directory, { recursive: true });

    const { weather } = await createReferenceDataLoader(directory)();
    expect(weather).toBeNull();

    const tool = getWeatherTool(async () => weather);
    expect(
      await tool.run({ date: '2026-12-14' }, { userId: 'u1', groupId: null }),
    ).toMatchObject({ ok: false, code: 'NO_DATA' });
  });
});
