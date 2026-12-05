import { describe, expect, it } from 'vitest';

import type { MenuItem, Place, PlaceOpeningPeriod } from '../domain/place.js';
import type { ImportTarget } from './dataset-importer.js';
import { importDataset, toOpeningPeriods } from './dataset-importer.js';

/** An in-memory {@link ImportTarget} that records the writes it received. */
class FakeImportTarget implements ImportTarget {
  places = new Map<string, Place>();
  menuItems = new Map<string, MenuItem>();
  readonly writes: Array<{
    places: readonly Place[];
    openingPeriods: readonly PlaceOpeningPeriod[];
    menuItems: readonly MenuItem[];
  }> = [];

  async listPlaces(): Promise<readonly Place[]> {
    return [...this.places.values()];
  }

  async listMenuItems(): Promise<readonly MenuItem[]> {
    return [...this.menuItems.values()];
  }

  async applyDataset(input: {
    places: readonly Place[];
    openingPeriods: readonly PlaceOpeningPeriod[];
    menuItems: readonly MenuItem[];
  }): Promise<void> {
    this.writes.push(input);

    this.places = new Map(input.places.map((place) => [place.id, place]));
    this.menuItems = new Map(
      input.menuItems.map((item) => [item.itemId, item]),
    );
  }
}

function buildPlace(id: string, overrides: Partial<Place> = {}): Place {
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
      mon: [{ startMinute: 600, endMinute: 1020 }],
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
    ...overrides,
  };
}

function buildMenuItem(
  itemId: string,
  placeId: string,
  overrides: Partial<MenuItem> = {},
): MenuItem {
  return {
    itemId,
    placeId,
    name: 'Vé thông thường',
    kind: 'ticket',
    priceVnd: 60000,
    ...overrides,
  };
}

function buildPlaceWithPeriods(
  id: string,
  monPeriods: readonly { startMinute: number; endMinute: number }[],
  overrides: Partial<Place> = {},
): Place {
  return buildPlace(id, {
    ...overrides,
    openingHours: {
      mon: monPeriods.map((period) => ({ ...period })),
      tue: [],
      wed: [],
      thu: [],
      fri: [],
      sat: [],
      sun: [],
    },
  });
}

describe('toOpeningPeriods', () => {
  it('flattens the opening hours into normalized rows', () => {
    const periods = toOpeningPeriods(buildPlace('p001'));

    expect(periods).toEqual([
      { placeId: 'p001', weekday: 0, startMinute: 600, endMinute: 1020 },
    ]);
  });

  it('returns no rows for a place without opening hours', () => {
    expect(
      toOpeningPeriods(buildPlace('p001', { openingHours: null })),
    ).toEqual([]);
  });
});

describe('importDataset', () => {
  it('imports places and menu items and preserves their source ids', async () => {
    const target = new FakeImportTarget();

    const result = await importDataset(target, {
      places: [buildPlace('p001'), buildPlace('p002')],
      menuItems: [
        buildMenuItem('p001-m1', 'p001'),
        buildMenuItem('p002-m1', 'p002'),
      ],
    });

    expect(result.report.totalPlaces).toBe(2);
    expect(result.report.totalMenuItems).toBe(2);
    expect(result.report.places.inserted).toBe(2);
    expect(result.report.places.updated).toBe(0);
    expect(result.report.places.unchanged).toBe(0);
    expect(result.report.menuItems.inserted).toBe(2);

    expect([...target.places.keys()]).toEqual(['p001', 'p002']);
    expect([...target.menuItems.keys()]).toEqual(['p001-m1', 'p002-m1']);
  });

  it('writes places and menu items in a single transaction', async () => {
    const target = new FakeImportTarget();

    await importDataset(target, {
      places: [buildPlace('p001')],
      menuItems: [buildMenuItem('p001-m1', 'p001')],
    });

    expect(target.writes).toHaveLength(1);
    expect(target.writes[0]?.places).toHaveLength(1);
    expect(target.writes[0]?.menuItems).toHaveLength(1);
  });

  it('is idempotent when run again with the same dataset', async () => {
    const target = new FakeImportTarget();

    const dataset = {
      places: [buildPlace('p001')],
      menuItems: [buildMenuItem('p001-m1', 'p001')],
    };

    await importDataset(target, dataset);
    const second = await importDataset(target, dataset);

    expect(second.report.places.inserted).toBe(0);
    expect(second.report.places.updated).toBe(0);
    expect(second.report.places.unchanged).toBe(1);
    expect(second.report.menuItems.inserted).toBe(0);
    expect(second.report.menuItems.updated).toBe(0);
    expect(second.report.menuItems.unchanged).toBe(1);

    expect(target.places.size).toBe(1);
    expect(target.menuItems.size).toBe(1);
  });

  it('does not duplicate menu items when run twice', async () => {
    const target = new FakeImportTarget();

    const dataset = {
      places: [buildPlace('p001')],
      menuItems: [buildMenuItem('p001-m1', 'p001')],
    };

    await importDataset(target, dataset);
    await importDataset(target, dataset);

    expect(target.menuItems.size).toBe(1);
  });

  it('reports an updated place when the source data changed', async () => {
    const target = new FakeImportTarget();

    await importDataset(target, {
      places: [buildPlace('p001')],
      menuItems: [buildMenuItem('p001-m1', 'p001')],
    });

    const second = await importDataset(target, {
      places: [buildPlace('p001', { ticketPriceVnd: 70000 })],
      menuItems: [buildMenuItem('p001-m1', 'p001')],
    });

    expect(second.report.places.updated).toBe(1);
    expect(second.report.places.unchanged).toBe(0);
    expect(target.places.get('p001')?.ticketPriceVnd).toBe(70000);
  });

  it('reports an updated menu item when the source data changed', async () => {
    const target = new FakeImportTarget();

    await importDataset(target, {
      places: [buildPlace('p001')],
      menuItems: [buildMenuItem('p001-m1', 'p001')],
    });

    const second = await importDataset(target, {
      places: [buildPlace('p001')],
      menuItems: [buildMenuItem('p001-m1', 'p001', { priceVnd: 55000 })],
    });

    expect(second.report.menuItems.updated).toBe(1);
    expect(target.menuItems.get('p001-m1')?.priceVnd).toBe(55000);
  });

  it('reports an updated place when only the opening periods changed', async () => {
    const target = new FakeImportTarget();

    await importDataset(target, {
      places: [buildPlace('p001')],
      menuItems: [],
    });

    const second = await importDataset(target, {
      places: [
        buildPlace('p001', {
          openingHours: {
            mon: [{ startMinute: 600, endMinute: 1020 }],
            tue: [{ startMinute: 540, endMinute: 1080 }],
            wed: [],
            thu: [],
            fri: [],
            sat: [],
            sun: [],
          },
        }),
      ],
      menuItems: [],
    });

    expect(second.report.places.updated).toBe(1);
  });
});

describe('importDataset — opening period report', () => {
  it('counts every period of a new place as inserted', async () => {
    const target = new FakeImportTarget();

    const result = await importDataset(target, {
      places: [
        buildPlaceWithPeriods('p001', [
          { startMinute: 600, endMinute: 1020 },
          { startMinute: 1080, endMinute: 1320 },
          { startMinute: 1380, endMinute: 1440 },
        ]),
      ],
      menuItems: [],
    });

    expect(result.report.openingPeriods.inserted).toBe(3);
    expect(result.report.openingPeriods.updated).toBe(0);
    expect(result.report.openingPeriods.unchanged).toBe(0);
    expect(result.report.openingPeriods.deleted).toBe(0);
  });

  it('counts every period as unchanged when the same dataset is imported again', async () => {
    const target = new FakeImportTarget();

    const dataset = {
      places: [
        buildPlaceWithPeriods('p001', [
          { startMinute: 600, endMinute: 1020 },
          { startMinute: 1080, endMinute: 1320 },
        ]),
      ],
      menuItems: [],
    };

    await importDataset(target, dataset);
    const second = await importDataset(target, dataset);

    expect(second.report.openingPeriods.inserted).toBe(0);
    expect(second.report.openingPeriods.updated).toBe(0);
    expect(second.report.openingPeriods.unchanged).toBe(2);
    expect(second.report.openingPeriods.deleted).toBe(0);
  });

  it('counts an added period as inserted and keeps the other periods unchanged', async () => {
    const target = new FakeImportTarget();

    await importDataset(target, {
      places: [
        buildPlaceWithPeriods('p001', [
          { startMinute: 600, endMinute: 1020 },
          { startMinute: 1080, endMinute: 1320 },
        ]),
      ],
      menuItems: [],
    });

    const second = await importDataset(target, {
      places: [
        buildPlaceWithPeriods('p001', [
          { startMinute: 600, endMinute: 1020 },
          { startMinute: 1080, endMinute: 1320 },
          { startMinute: 1380, endMinute: 1440 },
        ]),
      ],
      menuItems: [],
    });

    expect(second.report.openingPeriods.inserted).toBe(1);
    expect(second.report.openingPeriods.updated).toBe(0);
    expect(second.report.openingPeriods.unchanged).toBe(2);
    expect(second.report.openingPeriods.deleted).toBe(0);
  });

  it('reports a removed period as deleted', async () => {
    const target = new FakeImportTarget();

    await importDataset(target, {
      places: [
        buildPlaceWithPeriods('p001', [
          { startMinute: 600, endMinute: 1020 },
          { startMinute: 1080, endMinute: 1320 },
        ]),
      ],
      menuItems: [],
    });

    const second = await importDataset(target, {
      places: [
        buildPlaceWithPeriods('p001', [{ startMinute: 600, endMinute: 1020 }]),
      ],
      menuItems: [],
    });

    expect(second.report.openingPeriods.deleted).toBe(1);
    expect(second.report.openingPeriods.inserted).toBe(0);
    expect(second.report.openingPeriods.updated).toBe(0);
    expect(second.report.openingPeriods.unchanged).toBe(1);
  });

  it('reports a changed period as updated', async () => {
    const target = new FakeImportTarget();

    await importDataset(target, {
      places: [
        buildPlaceWithPeriods('p001', [
          { startMinute: 600, endMinute: 1020 },
          { startMinute: 1080, endMinute: 1320 },
        ]),
      ],
      menuItems: [],
    });

    const second = await importDataset(target, {
      places: [
        buildPlaceWithPeriods('p001', [
          { startMinute: 600, endMinute: 1140 },
          { startMinute: 1080, endMinute: 1320 },
        ]),
      ],
      menuItems: [],
    });

    expect(second.report.openingPeriods.updated).toBe(1);
    expect(second.report.openingPeriods.inserted).toBe(0);
    expect(second.report.openingPeriods.deleted).toBe(0);
    expect(second.report.openingPeriods.unchanged).toBe(1);
  });

  it('reports every period of a place that was removed as deleted', async () => {
    const target = new FakeImportTarget();

    await importDataset(target, {
      places: [
        buildPlaceWithPeriods('p001', [
          { startMinute: 600, endMinute: 1020 },
          { startMinute: 1080, endMinute: 1320 },
        ]),
      ],
      menuItems: [],
    });

    const second = await importDataset(target, {
      places: [],
      menuItems: [],
    });

    expect(second.report.openingPeriods.deleted).toBe(2);
    expect(second.report.openingPeriods.inserted).toBe(0);
    expect(second.report.openingPeriods.updated).toBe(0);
    expect(second.report.openingPeriods.unchanged).toBe(0);
  });

  it('keeps the period counts consistent with the place counts', async () => {
    const target = new FakeImportTarget();

    const result = await importDataset(target, {
      places: [
        buildPlaceWithPeriods('p001', [
          { startMinute: 600, endMinute: 1020 },
          { startMinute: 1080, endMinute: 1320 },
          { startMinute: 1380, endMinute: 1440 },
        ]),
      ],
      menuItems: [],
    });

    const periods = result.report.openingPeriods;

    expect(periods.inserted + periods.updated + periods.unchanged).toBe(
      result.report.totalPlaces === 0 ? 0 : 3,
    );
  });
});
