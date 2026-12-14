import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { buildWeather } from '../agent/domain/weather.js';
import { loadOfflineData } from './offline-data.js';

const temporaryDirectories: string[] = [];

async function dataFolder(files: Record<string, unknown>): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'atp-m7-data-'));

  temporaryDirectories.push(directory);

  for (const [name, content] of Object.entries(files)) {
    await writeFile(
      join(directory, name),
      typeof content === 'string' ? content : JSON.stringify(content),
      'utf8',
    );
  }

  return directory;
}

const place = {
  id: 'p001',
  name: 'Museum',
  name_en: 'Museum',
  category: 'museum',
  category_vi: 'Bảo tàng',
  district: 'Quận 1',
  address: '1 Street',
  lat: 10.7,
  lon: 106.7,
  coord_precision: 'poi',
  description: 'A museum',
  indoor_outdoor: 'indoor',
  ticket_price_vnd: 0,
  price_level: 2,
  typical_duration_min: 60,
  opening_hours: {
    mon: [['09:00', '17:00']],
    tue: [['09:00', '17:00']],
    wed: [['09:00', '17:00']],
    thu: [['09:00', '17:00']],
    fri: [['09:00', '17:00']],
    sat: [['09:00', '17:00']],
    sun: [['09:00', '17:00']],
  },
  opening_hours_note: null,
  interests: ['history'],
  sources: [{ url: 'https://example.com', covers: ['hours'] }],
};

const menu = {
  item_id: 'p001-1',
  place_id: 'p001',
  name: 'Vào cửa',
  kind: 'ticket',
  price_vnd: 0,
};

const travel = {
  place_ids: ['p001', 'p002'],
  minutes: [
    [0, 12],
    [13, 0],
  ],
};

const weather = {
  days: {
    '2026-12-14': { holiday: null, rain: Array.from({ length: 24 }, () => 10) },
  },
};

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe('offline data folder', () => {
  it('OD-01: places, menus, the travel matrix and the weather are read from the folder', async () => {
    const directory = await dataFolder({
      'places.json': [place],
      'menu_items.json': [menu],
      'travel_time_matrix.json': travel,
      'weather.json': weather,
    });

    const loaded = await loadOfflineData(directory);

    expect(loaded.ok).toBe(true);

    if (!loaded.ok) return;

    const found = await loaded.data.places.findById('p001');

    expect(found?.menuItems.map((item) => item.itemId)).toEqual(['p001-1']);
    expect(loaded.data.travelMatrix?.placeIds).toEqual(['p001', 'p002']);
    expect(loaded.data.weather?.days.get('2026-12-14')?.rain[0]).toBe(10);
  });

  it('OD-02: missing weather is null, never an invented forecast', async () => {
    const directory = await dataFolder({
      'places.json': [place],
      'menu_items.json': [menu],
      'travel_time_matrix.json': travel,
    });

    const loaded = await loadOfflineData(directory);

    expect(loaded.ok && loaded.data.weather).toBeNull();
  });

  it('OD-03: malformed weather is null, not partially trusted', async () => {
    const directory = await dataFolder({
      'places.json': [place],
      'menu_items.json': [menu],
      'travel_time_matrix.json': travel,
      'weather.json': { days: { '2026-12-14': { holiday: null, rain: [1] } } },
    });

    const loaded = await loadOfflineData(directory);

    expect(loaded.ok && loaded.data.weather).toBeNull();
  });

  it('OD-04: the same files always give the same weather', async () => {
    const directory = await dataFolder({
      'places.json': [place],
      'menu_items.json': [menu],
      'travel_time_matrix.json': travel,
      'weather.json': weather,
    });

    const first = await loadOfflineData(directory);
    const second = await loadOfflineData(directory);

    expect(
      first.ok && second.ok
        ? JSON.stringify([...first.data.weather!.days])
        : null,
    ).toEqual(
      second.ok ? JSON.stringify([...second.data.weather!.days]) : undefined,
    );
  });

  it('OD-05: a missing places file is a readable error', async () => {
    const directory = await dataFolder({ 'menu_items.json': [menu] });

    const loaded = await loadOfflineData(directory);

    expect(loaded.ok).toBe(false);
    expect(loaded.ok === false && loaded.message).toContain('data folder');
  });

  it('OD-06: an invalid dataset is rejected by the production parser', async () => {
    const directory = await dataFolder({
      'places.json': [{ ...place, category: 'not-a-category' }],
      'menu_items.json': [menu],
    });

    const loaded = await loadOfflineData(directory);

    expect(loaded.ok).toBe(false);
    expect(loaded.ok === false && loaded.message).toContain('category');
  });

  it('OD-07: the weather builder is the one the API uses', async () => {
    expect(buildWeather(weather)?.days.size).toBe(1);
  });
});
