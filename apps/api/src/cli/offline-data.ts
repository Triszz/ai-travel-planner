import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { PlaceWithMenu } from '../places/repositories/place.repository.js';
import type { MenuItem } from '../places/domain/place.js';
import { InMemoryPlaceRepository } from '../places/repositories/in-memory/in-memory-place.repository.js';
import {
  parseDataset,
  DatasetValidationError,
} from '../places/importer/dataset-parser.js';
import {
  buildTravelMatrix,
  type TravelMatrix,
} from '../agent/domain/travel-matrix.js';
import { buildWeather, type Weather } from '../agent/domain/weather.js';

/**
 * The offline data folder of a CLI run.
 *
 * Everything the agent needs is read from `--data` and nothing else:
 *
 * - places and menu items from `places.json` + `menu_items.json`, through the
 *   same strict parser the production importer uses, so the CLI cannot accept
 *   a dataset the application would reject;
 * - travel times from `travel_time_matrix.json`;
 * - weather from `weather.json`, the frozen file, **never** a live forecast.
 *
 * There is no live weather provider in this process at all: the CLI composes
 * the agent from these files only, so "offline" is a property of the wiring
 * rather than a flag someone could forget to set.
 */

export interface OfflineData {
  readonly places: InMemoryPlaceRepository;
  readonly travelMatrix: TravelMatrix | null;
  readonly weather: Weather | null;
}

export type LoadedOfflineData =
  | { readonly ok: true; readonly data: OfflineData }
  | { readonly ok: false; readonly message: string };

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8')) as unknown;
}

export async function loadOfflineData(
  dataDir: string,
): Promise<LoadedOfflineData> {
  let rawPlaces: unknown;
  let rawMenu: unknown;

  try {
    rawPlaces = await readJson(join(dataDir, 'places.json'));
    rawMenu = await readJson(join(dataDir, 'menu_items.json'));
  } catch (error) {
    return {
      ok: false,
      message: `The data folder could not be read (${join(dataDir, 'places.json')}, ${join(dataDir, 'menu_items.json')}): ${
        error instanceof Error ? error.message : 'unknown error'
      }`,
    };
  }

  let parsed;

  try {
    parsed = parseDataset(rawPlaces, rawMenu);
  } catch (error) {
    if (error instanceof DatasetValidationError) {
      return { ok: false, message: `The dataset is invalid: ${error.message}` };
    }

    throw error;
  }

  const menuByPlace = new Map<string, MenuItem[]>();

  for (const item of parsed.menuItems) {
    const list = menuByPlace.get(item.placeId) ?? [];

    list.push(item);
    menuByPlace.set(item.placeId, list);
  }

  const places: PlaceWithMenu[] = parsed.places.map((place) => ({
    ...place,
    menuItems: menuByPlace.get(place.id) ?? [],
  }));

  // Travel time and weather are reference files: a missing or malformed one is
  // `null`, which the tools and the validator report as `NO_DATA` rather than
  // reading as a permissive default (no route = 0 minutes, no rain = 0%).
  const travelMatrix = buildTravelMatrix(
    await readJsonOrNull(join(dataDir, 'travel_time_matrix.json')),
  );
  const weather = buildWeather(
    await readJsonOrNull(join(dataDir, 'weather.json')),
  );

  return {
    ok: true,
    data: {
      places: new InMemoryPlaceRepository(places),
      travelMatrix,
      weather,
    },
  };
}

async function readJsonOrNull(path: string): Promise<unknown> {
  try {
    return await readJson(path);
  } catch {
    return null;
  }
}
