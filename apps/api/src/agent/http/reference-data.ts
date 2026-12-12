import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  buildTravelMatrix,
  type TravelMatrix,
} from '../domain/travel-matrix.js';
import { buildWeather, type Weather } from '../domain/weather.js';

/**
 * Loads the agent's local reference data (`data/*.json`).
 *
 * Travel time and weather are read-only reference files, not per-user data, so
 * they are read once and cached for the process. A missing or malformed file is
 * `null`, which the tools report as `NO_DATA`: it is never replaced by a guess.
 */
export interface AgentReferenceData {
  readonly travelMatrix: TravelMatrix | null;
  readonly weather: Weather | null;
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

export function createReferenceDataLoader(dataDir: string) {
  let cached: Promise<AgentReferenceData> | undefined;

  return function load(): Promise<AgentReferenceData> {
    cached ??= (async () => ({
      travelMatrix: buildTravelMatrix(
        await readJson(join(dataDir, 'travel_time_matrix.json')),
      ),
      weather: buildWeather(await readJson(join(dataDir, 'weather.json'))),
    }))();

    return cached;
  };
}
