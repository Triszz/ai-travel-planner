import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildTravelMatrix } from '../../agent/domain/travel-matrix.js';
import { isCandidatePlace, menuOf } from '../../agent/domain/candidate.js';
import { getMenuTool } from '../../agent/tools/get-menu.tool.js';
import { searchPlacesTool } from '../../agent/tools/search-places.tool.js';
import type { ToolContext } from '../../agent/tools/tool.js';
import { buildOpeningHours } from '../domain/opening-hours.js';
import type { MenuItem, Place } from '../domain/place.js';
import {
  hasValidOpeningHours,
  hasValidTicketPrice,
  isEligiblePlace,
} from '../domain/place-eligibility.js';
import { PlacesService } from '../places.service.js';
import { InMemoryPlaceRepository } from '../repositories/in-memory/in-memory-place.repository.js';
import type { PlaceWithMenu } from '../repositories/place.repository.js';
import { DatasetValidationError, parseDataset } from './dataset-parser.js';
import { findDefaultDatasetPath } from './dataset-path.js';
import { importDataset, type ImportTarget } from './dataset-importer.js';

/**
 * T-A6 (Phase B): shared-dataset cardinality, integrity, and candidate
 * eligibility regression suite (DS-01..DS-07).
 *
 * Source of truth is the tracked `data/` folder (150 checked places,
 * 3-8 priced menu items each per the brief, motorbike travel-time
 * matrix). Tests read the tracked files read-only; malformed cases use
 * temporary in-memory fixtures. The production dataset is never mutated.
 *
 * Known, documented discrepancy (DECISIONS.md G3): the brief's literal
 * "3 to 8 menu items per place" is a data-quality expectation. 46 sight
 * places (museums, landmarks, religious sites, parks, art venues,
 * markets) publish 1-2 items; the evaluator (`travel-eval/eval.mjs`)
 * warns only and exempts sights from the 3-item minimum. DS-01 encodes
 * the brief requirement as an expected-fail so the gap stays visible
 * and turns green automatically if the source data is ever corrected
 * with verified records. No assertion is weakened to match the data.
 */

const dataDir = findDefaultDatasetPath();
const rawPlaces = JSON.parse(
  readFileSync(path.join(dataDir, 'places.json'), 'utf8'),
) as Record<string, unknown>[];
const rawMenuItems = JSON.parse(
  readFileSync(path.join(dataDir, 'menu_items.json'), 'utf8'),
) as Record<string, unknown>[];
const rawMatrix = JSON.parse(
  readFileSync(path.join(dataDir, 'travel_time_matrix.json'), 'utf8'),
) as Record<string, unknown>;

const parsed = parseDataset(rawPlaces, rawMenuItems);

const menusByPlace = new Map<string, MenuItem[]>();
for (const item of parsed.menuItems) {
  const list = menusByPlace.get(item.placeId) ?? [];
  list.push(item);
  menusByPlace.set(item.placeId, list);
}

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

function rawPlace(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 'p001',
    name: 'Fixture Museum',
    name_en: null,
    category: 'museum',
    category_vi: 'Bảo tàng',
    district: 'Quận 3',
    address: '1 Fixture Street',
    lat: 10.77,
    lon: 106.69,
    coord_precision: 'poi',
    description: 'Fixture',
    indoor_outdoor: 'indoor',
    ticket_price_vnd: 40000,
    price_level: 2,
    typical_duration_min: 90,
    opening_hours: Object.fromEntries(
      WEEKDAYS.map((d) => [d, [['09:00', '17:00']]]),
    ),
    opening_hours_note: null,
    interests: ['history'],
    sources: [{ url: 'https://example.org/p001', covers: ['hours'] }],
    checked_at: '2026-11-24',
    ...overrides,
  };
}

function rawMenu(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    item_id: 'p001-m1',
    place_id: 'p001',
    name: 'Adult ticket',
    kind: 'ticket',
    price_vnd: 40000,
    ...overrides,
  };
}

const DAY_HOURS = buildOpeningHours(
  Object.fromEntries(WEEKDAYS.map((d) => [d, [['09:00', '17:00']]])),
);

function fixturePlace(id: string, overrides: Partial<Place> = {}): Place {
  return {
    id,
    name: `Fixture ${id}`,
    nameEn: null,
    category: 'museum',
    categoryVi: 'Bảo tàng',
    district: 'Quận 3',
    address: '1 Fixture Street',
    lat: 10.77,
    lon: 106.69,
    coordPrecision: 'poi',
    description: 'Fixture',
    indoorOutdoor: 'indoor',
    ticketPriceVnd: 40000,
    priceLevel: 2,
    typicalDurationMin: 90,
    openingHours: DAY_HOURS,
    openingHoursNote: null,
    interests: ['history'],
    sources: [{ url: 'https://example.org', covers: ['hours'] }],
    ...overrides,
  };
}

function fixtureItem(
  itemId: string,
  placeId: string,
  overrides: Partial<MenuItem> = {},
): MenuItem {
  return {
    itemId,
    placeId,
    name: 'Adult ticket',
    kind: 'ticket',
    priceVnd: 40000,
    ...overrides,
  };
}

function withMenu(place: Place, menuItems: MenuItem[]): PlaceWithMenu {
  return { ...place, menuItems };
}

const toolContext: ToolContext = { userId: 'u1', groupId: null };

// ------------------------------------------------------------------ DS-01

describe('DS-01 shared dataset cardinality', () => {
  it('DS-01a: exactly 150 unique place records', () => {
    expect(parsed.places).toHaveLength(150);
    expect(new Set(parsed.places.map((p) => p.id)).size).toBe(150);
  });

  it('DS-01b: no place exceeds 8 menu items, and every item has a valid price', () => {
    for (const place of parsed.places) {
      const items = menusByPlace.get(place.id) ?? [];
      expect(items.length, place.id).toBeLessThanOrEqual(8);
      for (const item of items) {
        expect(Number.isInteger(item.priceVnd), item.itemId).toBe(true);
        expect(item.priceVnd, item.itemId).toBeGreaterThanOrEqual(0);
      }
    }
  });

  // The brief requires 3-8 priced items per place. The tracked dataset
  // currently publishes 1-2 items for 46 sight places (DECISIONS G3).
  // This expected-fail keeps the official requirement visible instead
  // of weakening the assertion to fit the data.
  it.fails(
    'DS-01c: every place has between 3 and 8 menu items (brief requirement; 46 sights currently at 1-2)',
    () => {
      for (const place of parsed.places) {
        const count = (menusByPlace.get(place.id) ?? []).length;
        expect(
          count,
          `${place.id} (${place.category}) has ${count}`,
        ).toBeGreaterThanOrEqual(3);
        expect(count).toBeLessThanOrEqual(8);
      }
    },
  );
});

// ------------------------------------------------------------------ DS-02

describe('DS-02 required metadata', () => {
  it('DS-02a: every tracked place has valid weekday opening hours', () => {
    for (const place of parsed.places) {
      expect(place.openingHours, place.id).not.toBeNull();
      expect(hasValidOpeningHours(place), place.id).toBe(true);
    }
  });

  it('DS-02b: every tracked place has a valid ticket price and price level', () => {
    for (const place of parsed.places) {
      expect(hasValidTicketPrice(place), place.id).toBe(true);
    }
  });

  it('DS-02c: every tracked place has a valid indoor/outdoor classification', () => {
    for (const place of parsed.places) {
      expect(['indoor', 'outdoor'], place.id).toContain(place.indoorOutdoor);
    }
  });

  it('DS-02d: every tracked place carries non-empty source attribution', () => {
    for (const place of parsed.places) {
      expect(place.sources.length, place.id).toBeGreaterThan(0);
      for (const source of place.sources) {
        expect(source.url.trim(), place.id).not.toBe('');
      }
    }
  });

  it('DS-02e: every tracked raw place has a real ISO date-checked value', () => {
    for (const raw of rawPlaces) {
      const checkedAt = raw.checked_at;
      expect(typeof checkedAt, String(raw.id)).toBe('string');
      expect(
        /^\d{4}-\d{2}-\d{2}$/.test(checkedAt as string),
        String(raw.id),
      ).toBe(true);
      expect(
        Number.isNaN(Date.parse(checkedAt as string)),
        String(raw.id),
      ).toBe(false);
    }
  });

  it('DS-02f: documents the schema gap — checked_at is dropped by parser and Prisma schema', () => {
    // The raw dataset publishes `checked_at` (all 150 rows, 2026-11-24),
    // but ParsedPlace/Place and the Prisma Place model have no such
    // field, so the importer never persists it. Recorded here so the
    // gap is a tested fact, not a silent assumption.
    expect(rawPlaces.every((raw) => typeof raw.checked_at === 'string')).toBe(
      true,
    );
    expect('checkedAt' in parsed.places[0]!).toBe(false);
  });
});

// ------------------------------------------------------------------ DS-03

describe('DS-03 referential integrity', () => {
  it('DS-03a: tracked menu items are unique and reference existing places', () => {
    expect(new Set(parsed.menuItems.map((i) => i.itemId)).size).toBe(
      parsed.menuItems.length,
    );
    const placeIds = new Set(parsed.places.map((p) => p.id));
    for (const item of parsed.menuItems) {
      expect(placeIds.has(item.placeId), item.itemId).toBe(true);
    }
  });

  it('DS-03b: duplicate place IDs are rejected by parseDataset', () => {
    expect(() => parseDataset([rawPlace(), rawPlace()], [rawMenu()])).toThrow(
      DatasetValidationError,
    );
  });

  it('DS-03c: duplicate menu item IDs are rejected', () => {
    expect(() => parseDataset([rawPlace()], [rawMenu(), rawMenu()])).toThrow(
      /duplicated/,
    );
  });

  it('DS-03d: a menu item referencing an unknown place is rejected, never ignored', () => {
    expect(() =>
      parseDataset([rawPlace()], [rawMenu({ place_id: 'p999' })]),
    ).toThrow(/unknown place/);
  });

  it('DS-03e: the tracked travel matrix is buildable, square, and references exactly the place set', () => {
    const matrix = buildTravelMatrix(rawMatrix);
    expect(matrix).not.toBeNull();
    expect(matrix!.placeIds).toHaveLength(150);
    expect(new Set(matrix!.placeIds).size).toBe(150);
    expect(new Set(matrix!.placeIds)).toEqual(
      new Set(parsed.places.map((p) => p.id)),
    );
    expect(matrix!.minutes).toHaveLength(150);
    for (let i = 0; i < 150; i += 1) {
      expect(matrix!.minutes[i]).toHaveLength(150);
      for (let j = 0; j < 150; j += 1) {
        const value = matrix!.minutes[i]![j];
        expect(value === null || (Number.isInteger(value) && value >= 0)).toBe(
          true,
        );
        if (i === j) {
          expect(value, matrix!.placeIds[i]).toBe(0);
        }
      }
    }
  });

  it('DS-03f: malformed matrices (duplicate nodes, non-square, negative) yield null, never a partial matrix', () => {
    expect(
      buildTravelMatrix({
        place_ids: ['p001', 'p001'],
        minutes: [
          [0, 1],
          [1, 0],
        ],
      }),
    ).toBeNull();
    expect(
      buildTravelMatrix({ place_ids: ['p001'], minutes: [[0], [0]] }),
    ).toBeNull();
    expect(
      buildTravelMatrix({
        place_ids: ['p001', 'p002'],
        minutes: [
          [0, -1],
          [1, 0],
        ],
      }),
    ).toBeNull();
  });
});

// ------------------------------------------------------------------ DS-04

describe('DS-04 missing-hours eligibility (real PlacesService/search_places path)', () => {
  it('DS-04a: a place with null opening hours is excluded from search_places results', async () => {
    const valid = withMenu(fixturePlace('p001'), [
      fixtureItem('p001-m1', 'p001'),
    ]);
    const noHours = withMenu(fixturePlace('p002', { openingHours: null }), [
      fixtureItem('p002-m1', 'p002'),
    ]);
    const repository = new InMemoryPlaceRepository([valid, noHours]);
    const tool = searchPlacesTool(repository);

    const result = await tool.run({}, toolContext);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items.map((i) => i.id)).toEqual(['p001']);
  });

  it('DS-04b: malformed raw hours normalize to null and the place is ineligible', () => {
    const malformed = buildOpeningHours({
      mon: [['25:00', '26:00']],
      tue: [],
      wed: [],
      thu: [],
      fri: [],
      sat: [],
      sun: [],
    });
    expect(malformed).toBeNull();
    const place = fixturePlace('p003', { openingHours: malformed });
    expect(isEligiblePlace(place, [fixtureItem('p003-m1', 'p003')])).toBe(
      false,
    );
  });

  it('DS-04c: a place closed for the whole week is excluded even with a valid menu', async () => {
    const closedWeek = buildOpeningHours({
      mon: [],
      tue: [],
      wed: [],
      thu: [],
      fri: [],
      sat: [],
      sun: [],
    });
    const place = withMenu(fixturePlace('p004', { openingHours: closedWeek }), [
      fixtureItem('p004-m1', 'p004'),
    ]);
    const service = new PlacesService(new InMemoryPlaceRepository([place]));
    const result = await service.search({});
    expect(result.items).toHaveLength(0);
  });
});

// ------------------------------------------------------------------ DS-05

describe('DS-05 missing/invalid-menu eligibility', () => {
  it('DS-05a: a place with no menu items is not a candidate (search_places and get_menu)', async () => {
    const place = withMenu(fixturePlace('p001'), []);
    const repository = new InMemoryPlaceRepository([place]);

    const search = await searchPlacesTool(repository).run({}, toolContext);
    expect(search.ok).toBe(true);
    if (search.ok) expect(search.data.items).toHaveLength(0);

    const menu = await getMenuTool((id) => repository.findById(id)).run(
      { place: 'p001' },
      toolContext,
    );
    expect(menu).toMatchObject({ ok: false, code: 'NOT_CANDIDATE' });
  });

  it('DS-05b: a place whose only items have invalid prices is not a candidate', async () => {
    const invalid = fixtureItem('p001-bad', 'p001', { priceVnd: -5 });
    const place = withMenu(fixturePlace('p001'), [invalid]);
    expect(isCandidatePlace(place, place.menuItems)).toBe(false);

    const menu = await getMenuTool(async () => place).run(
      { place: 'p001' },
      toolContext,
    );
    expect(menu).toMatchObject({ ok: false, code: 'NOT_CANDIDATE' });
  });

  it('DS-05c: invalid items are dropped; one valid item makes the place a candidate', () => {
    const place = fixturePlace('p001');
    const items = [
      fixtureItem('p001-bad', 'p001', { priceVnd: -1 }),
      fixtureItem('p001-good', 'p001'),
    ];
    expect(isCandidatePlace(place, items)).toBe(true);
    expect(menuOf(items).map((i) => i.itemId)).toEqual(['p001-good']);
  });

  it('DS-05d: a 2-item sight IS a candidate under the current contract, while violating the brief 3-8 expectation (tracked in DS-01c)', () => {
    // This pins the current, documented product decision (DECISIONS G3):
    // candidate = hours + ticket price + >=1 valid item. The 3-item
    // minimum is a dataset-quality expectation enforced only as an
    // evaluator warning; no new policy is imposed here.
    const place = fixturePlace('p005');
    const items = [
      fixtureItem('p005-m1', 'p005'),
      fixtureItem('p005-m2', 'p005'),
    ];
    expect(isCandidatePlace(place, items)).toBe(true);
    expect(items).toHaveLength(2);
  });
});

// ------------------------------------------------------------------ DS-06

describe('DS-06 importer rejection and atomicity', () => {
  it('DS-06a: malformed records fail with a named DatasetValidationError', () => {
    expect(() =>
      parseDataset([rawPlace({ ticket_price_vnd: -1 })], []),
    ).toThrow(DatasetValidationError);
    expect(() =>
      parseDataset([rawPlace({ indoor_outdoor: 'both' })], []),
    ).toThrow(/p001\.indoor_outdoor/);
    expect(() => parseDataset([rawPlace({ sources: [] })], [])).toThrow(
      /p001\.sources/,
    );
  });

  it('DS-06b: parsing runs before any write — a malformed dataset never reaches applyDataset', async () => {
    const writes: unknown[] = [];
    const target: ImportTarget = {
      listPlaces: async () => [],
      listMenuItems: async () => [],
      applyDataset: async (input) => {
        writes.push(input);
      },
    };

    // CLI order (import-dataset.cli.ts): parseDataset, then importDataset.
    expect(() =>
      parseDataset([rawPlace()], [rawMenu({ place_id: 'p999' })]),
    ).toThrow(DatasetValidationError);
    expect(writes).toHaveLength(0);

    // And a valid parse imports exactly once.
    const valid = parseDataset([rawPlace()], [rawMenu()]);
    await importDataset(target, valid);
    expect(writes).toHaveLength(1);
  });

  it('DS-06c: the persistence contract is all-or-nothing — a failing applyDataset leaves the store unchanged', async () => {
    const target: ImportTarget = {
      listPlaces: async () => [],
      listMenuItems: async () => [],
      applyDataset: async () => {
        throw new Error('transaction aborted');
      },
    };
    const valid = parseDataset([rawPlace()], [rawMenu()]);
    await expect(importDataset(target, valid)).rejects.toThrow(
      'transaction aborted',
    );
    // PrismaImportTarget implements the atomicity promise with a single
    // $transaction; here the throwing target proves importDataset itself
    // performs no partial writes before applyDataset.
    expect(await target.listPlaces()).toEqual([]);
  });
});

// ------------------------------------------------------------------ DS-07

describe('DS-07 default and explicit dataset path (T-A1 contract)', () => {
  it('DS-07a: the default resolves to the tracked data/ folder holding the 150-place dataset', () => {
    expect(path.basename(dataDir)).toBe('data');
    expect(dataDir).not.toContain('atp-data-export');
    expect(parsed.places).toHaveLength(150);
  });
});

// ------------------------------------------------------- eligibility census

describe('DS census: tracked places under the actual candidate predicate', () => {
  it('all 150 tracked places are currently candidates; exclusion categories are empty', () => {
    let eligible = 0;
    const noHours: string[] = [];
    const noMenu: string[] = [];
    const badTicket: string[] = [];

    for (const place of parsed.places) {
      const items = menusByPlace.get(place.id) ?? [];
      if (!hasValidOpeningHours(place)) noHours.push(place.id);
      if (!items.some((i) => i.priceVnd >= 0)) noMenu.push(place.id);
      if (!hasValidTicketPrice(place)) badTicket.push(place.id);
      if (isEligiblePlace(place, items)) eligible += 1;
    }

    expect(noHours).toEqual([]);
    expect(noMenu).toEqual([]);
    expect(badTicket).toEqual([]);
    expect(eligible).toBe(150);
  });
});
