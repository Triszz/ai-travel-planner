import { describe, expect, it } from 'vitest';

import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import { PLACE_CATEGORIES, PLACE_DISTRICTS } from './domain/place.js';
import {
  MAX_LIMIT,
  PlacesService,
  parseSearchQuery,
} from './places.service.js';
import {
  buildTestOpeningHours,
  InMemoryPlaceRepository,
} from './repositories/in-memory/in-memory-place.repository.js';
import type { PlaceWithMenu } from './repositories/place.repository.js';

/**
 * Runs the given function and returns the problem details it threw.
 *
 * It returns `undefined` when the function does not throw, so a test can
 * assert on the status, the code and the parameter extension.
 */
function captureProblem(
  run: () => unknown,
): ProblemDetailsException | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof ProblemDetailsException) {
      return error;
    }

    throw error;
  }

  return undefined;
}

function buildPlace(overrides: Partial<PlaceWithMenu> = {}): PlaceWithMenu {
  return {
    id: 'p001',
    name: 'Bảo tàng Chứng tích Chiến tranh',
    nameEn: 'War Remnants Museum',
    category: 'museum',
    categoryVi: 'Bảo tàng',
    district: 'Quận 3',
    address: '28 Võ Văn Tần, Quận 3, TP.HCM',
    lat: 10.7795,
    lon: 106.692,
    coordPrecision: 'poi',
    description: 'Bảo tàng trưng bày hình ảnh, hiện vật.',
    indoorOutdoor: 'indoor',
    ticketPriceVnd: 60000,
    priceLevel: 2,
    typicalDurationMin: 120,
    openingHours: buildTestOpeningHours({
      mon: [{ startMinute: 600, endMinute: 1020 }],
      sat: [{ startMinute: 540, endMinute: 1320 }],
      sun: [{ startMinute: 540, endMinute: 1320 }],
    }),
    openingHoursNote: null,
    interests: ['history', 'culture'],
    sources: [{ url: 'https://example.org', covers: ['hours'] }],
    menuItems: [
      {
        itemId: 'p001-m1',
        placeId: 'p001',
        name: 'Vé thông thường (người lớn)',
        kind: 'ticket',
        priceVnd: 60000,
      },
    ],
    ...overrides,
  };
}

function buildRepository(
  places: readonly PlaceWithMenu[],
): InMemoryPlaceRepository {
  return new InMemoryPlaceRepository(places);
}

describe('parseSearchQuery', () => {
  it('accepts an empty query', () => {
    expect(parseSearchQuery({})).toEqual({});
  });

  it('parses the category and district filters', () => {
    expect(
      parseSearchQuery({ category: 'museum', district: 'Quận 3' }),
    ).toEqual({
      category: 'museum',
      district: 'Quận 3',
    });
  });

  it('parses the weekday and time filters', () => {
    expect(parseSearchQuery({ weekday: 'mon', time: '10:00' })).toEqual({
      weekday: 0,
      minute: 600,
    });
  });

  it('parses the price level filter', () => {
    expect(parseSearchQuery({ priceLevel: '3' })).toEqual({
      minPriceLevel: 3,
      maxPriceLevel: 3,
    });
  });

  it('rejects an unknown weekday', () => {
    expect(() => parseSearchQuery({ weekday: 'funday' })).toThrow(
      ProblemDetailsException,
    );
  });

  it('rejects a malformed time', () => {
    expect(() => parseSearchQuery({ time: '25:00' })).toThrow(
      ProblemDetailsException,
    );
    expect(() => parseSearchQuery({ time: '10h00' })).toThrow(
      ProblemDetailsException,
    );
  });

  it('rejects an out-of-range price level', () => {
    expect(() => parseSearchQuery({ priceLevel: '9' })).toThrow(
      ProblemDetailsException,
    );
    expect(() => parseSearchQuery({ priceLevel: 'cheap' })).toThrow(
      ProblemDetailsException,
    );
  });

  it('rejects a non-positive limit and a negative offset', () => {
    expect(() => parseSearchQuery({ limit: '0' })).toThrow(
      ProblemDetailsException,
    );
    expect(() => parseSearchQuery({ offset: '-1' })).toThrow(
      ProblemDetailsException,
    );
  });

  it('keeps a weekday without a time, without an opening status', () => {
    expect(parseSearchQuery({ weekday: 'mon' })).toEqual({ weekday: 0 });
  });

  it('keeps a time without a weekday, without an opening status', () => {
    expect(parseSearchQuery({ time: '10:00' })).toEqual({ minute: 600 });
  });

  it('rejects an unsupported category', () => {
    const error = captureProblem(() =>
      parseSearchQuery({ category: 'spaceport' }),
    );

    expect(error?.status).toBe(400);
    expect(error?.code).toBe('INVALID_SEARCH_FILTER');
    expect(error?.type).toBe('invalid-search-filter');
    expect(error?.extensions['parameter']).toBe('category');
  });

  it('rejects a category that only differs in case', () => {
    // The value is not transformed: `Museum` is not `museum`.
    const error = captureProblem(() =>
      parseSearchQuery({ category: 'Museum' }),
    );

    expect(error?.status).toBe(400);
    expect(error?.code).toBe('INVALID_SEARCH_FILTER');
    expect(error?.extensions['parameter']).toBe('category');
  });

  it('rejects a category with surrounding whitespace', () => {
    const error = captureProblem(() =>
      parseSearchQuery({ category: ' museum' }),
    );

    expect(error?.status).toBe(400);
    expect(error?.code).toBe('INVALID_SEARCH_FILTER');
    expect(error?.extensions['parameter']).toBe('category');
  });

  it('rejects an unsupported district', () => {
    const error = captureProblem(() =>
      parseSearchQuery({ district: 'Quận 99' }),
    );

    expect(error?.status).toBe(400);
    expect(error?.code).toBe('INVALID_SEARCH_FILTER');
    expect(error?.type).toBe('invalid-search-filter');
    expect(error?.extensions['parameter']).toBe('district');
  });

  it('rejects a district that only differs in case', () => {
    const error = captureProblem(() =>
      parseSearchQuery({ district: 'quận 1' }),
    );

    expect(error?.status).toBe(400);
    expect(error?.code).toBe('INVALID_SEARCH_FILTER');
    expect(error?.extensions['parameter']).toBe('district');
  });

  it('accepts every category of the published taxonomy', () => {
    for (const category of PLACE_CATEGORIES) {
      expect(parseSearchQuery({ category })).toEqual({ category });
    }
  });

  it('accepts every district of the published taxonomy', () => {
    for (const district of PLACE_DISTRICTS) {
      expect(parseSearchQuery({ district })).toEqual({ district });
    }
  });

  it('treats an empty category and district as omitted', () => {
    expect(parseSearchQuery({ category: '', district: '' })).toEqual({});
  });

  it('caps the limit at the maximum', () => {
    expect(parseSearchQuery({ limit: '10000' })).toEqual({ limit: MAX_LIMIT });
  });
});

describe('PlacesService.search', () => {
  it('returns every eligible place when no filter is given', async () => {
    const repository = buildRepository([
      buildPlace(),
      buildPlace({ id: 'p002', name: 'Chợ Bến Thành', category: 'market' }),
    ]);

    const service = new PlacesService(repository);
    const result = await service.search({});

    expect(result.items).toHaveLength(2);
    expect(result.total).toBe(2);
  });

  it('filters by category', async () => {
    const repository = buildRepository([
      buildPlace(),
      buildPlace({ id: 'p002', name: 'Chợ Bến Thành', category: 'market' }),
    ]);

    const service = new PlacesService(repository);
    const result = await service.search({ category: 'market' });

    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.id).toBe('p002');
  });

  it('filters by district', async () => {
    const repository = buildRepository([
      buildPlace(),
      buildPlace({ id: 'p002', name: 'Chợ Bến Thành', district: 'Quận 1' }),
    ]);

    const service = new PlacesService(repository);
    const result = await service.search({ district: 'Quận 1' });

    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.id).toBe('p002');
  });

  it('filters by price level', async () => {
    const repository = buildRepository([
      buildPlace(),
      buildPlace({ id: 'p002', name: 'Quán cà phê', priceLevel: 4 }),
    ]);

    const service = new PlacesService(repository);
    const result = await service.search({
      minPriceLevel: 3,
      maxPriceLevel: 4,
    });

    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.id).toBe('p002');
  });

  it('filters by weekday and time', async () => {
    const repository = buildRepository([buildPlace()]);

    const service = new PlacesService(repository);

    const open = await service.search({ weekday: 0, minute: 700 });
    expect(open.items).toHaveLength(1);

    const closed = await service.search({ weekday: 0, minute: 1100 });
    expect(closed.items).toHaveLength(0);
  });

  it('keeps a place that is open through an overnight period', async () => {
    const repository = buildRepository([
      buildPlace({
        openingHours: buildTestOpeningHours({
          mon: [{ startMinute: 600, endMinute: 1500 }],
        }),
      }),
    ]);

    const service = new PlacesService(repository);

    const result = await service.search({ weekday: 1, minute: 30 });

    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.openingStatus?.open).toBe(true);
  });

  it('combines multiple filters', async () => {
    const repository = buildRepository([
      buildPlace(),
      buildPlace({ id: 'p002', name: 'Chợ Bến Thành', category: 'market' }),
      buildPlace({
        id: 'p003',
        name: 'Quán cà phê',
        category: 'cafe',
        district: 'Quận 1',
      }),
    ]);

    const service = new PlacesService(repository);
    const result = await service.search({
      category: 'cafe',
      district: 'Quận 1',
      minPriceLevel: 1,
      maxPriceLevel: 4,
    });

    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.id).toBe('p003');
  });

  it('returns no result when nothing matches', async () => {
    const repository = buildRepository([buildPlace()]);

    const service = new PlacesService(repository);

    // `nightlife` is a valid category, but the fixture holds no such place.
    const result = await service.search({ category: 'nightlife' });

    expect(result.items).toHaveLength(0);
    expect(result.total).toBe(0);
  });

  it('excludes a place without opening hours', async () => {
    const repository = buildRepository([buildPlace({ openingHours: null })]);

    const service = new PlacesService(repository);
    const result = await service.search({});

    expect(result.items).toHaveLength(0);
  });

  it('excludes a place without a valid ticket price', async () => {
    const repository = buildRepository([buildPlace({ ticketPriceVnd: -1 })]);

    const service = new PlacesService(repository);
    const result = await service.search({});

    expect(result.items).toHaveLength(0);
  });

  it('excludes a place without any menu item', async () => {
    const repository = buildRepository([buildPlace({ menuItems: [] })]);

    const service = new PlacesService(repository);
    const result = await service.search({});

    expect(result.items).toHaveLength(0);
  });

  it('excludes a place that is closed for the whole week', async () => {
    const repository = buildRepository([
      buildPlace({
        openingHours: buildTestOpeningHours({}),
      }),
    ]);

    const service = new PlacesService(repository);
    const result = await service.search({});

    expect(result.items).toHaveLength(0);
    expect(result.total).toBe(0);
  });

  it('does not report an opening status when no weekday and time were requested', async () => {
    const repository = buildRepository([buildPlace()]);

    const service = new PlacesService(repository);
    const result = await service.search({});

    expect(result.items[0]?.openingStatus).toBeUndefined();
  });

  it('reports the opening status when a weekday and a time were requested', async () => {
    const repository = buildRepository([buildPlace()]);

    const service = new PlacesService(repository);
    const result = await service.search({ weekday: 0, minute: 600 });

    expect(result.items[0]?.openingStatus).toEqual({
      open: true,
      weekday: 'mon',
      time: '10:00',
      closesAtMinute: 1020,
    });
  });

  it('reports the closing time of an overnight continuation', async () => {
    const repository = buildRepository([
      buildPlace({
        openingHours: buildTestOpeningHours({
          mon: [{ startMinute: 600, endMinute: 1500 }],
        }),
      }),
    ]);

    const service = new PlacesService(repository);
    const result = await service.search({ weekday: 1, minute: 30 });

    expect(result.items[0]?.openingStatus?.closesAtMinute).toBe(60);
  });

  it('limits the page size but keeps the full match count', async () => {
    const repository = buildRepository([
      buildPlace({ id: 'p001', name: 'A' }),
      buildPlace({ id: 'p002', name: 'B' }),
      buildPlace({ id: 'p003', name: 'C' }),
    ]);

    const service = new PlacesService(repository);
    const result = await service.search({ limit: 2 });

    expect(result.items).toHaveLength(2);
    expect(result.total).toBe(3);
    expect(result.limit).toBe(2);
  });

  it('applies the offset after the domain filters', async () => {
    const repository = buildRepository([
      buildPlace({ id: 'p001', name: 'A' }),
      buildPlace({ id: 'p002', name: 'B' }),
      buildPlace({ id: 'p003', name: 'C' }),
    ]);

    const service = new PlacesService(repository);
    const result = await service.search({ offset: 1, limit: 2 });

    expect(result.items.map((place) => place.id)).toEqual(['p002', 'p003']);
    expect(result.total).toBe(3);
    expect(result.offset).toBe(1);
  });

  it('does not cut a page short because a candidate was ineligible', async () => {
    const repository = buildRepository([
      buildPlace({ id: 'p001', name: 'A' }),
      buildPlace({ id: 'p002', name: 'B', openingHours: null }),
      buildPlace({ id: 'p003', name: 'C' }),
    ]);

    const service = new PlacesService(repository);
    const result = await service.search({ limit: 2 });

    expect(result.items.map((place) => place.id)).toEqual(['p001', 'p003']);
    expect(result.total).toBe(2);
  });
});

describe('PlacesService.findById', () => {
  it('returns the place with its menu items', async () => {
    const repository = buildRepository([buildPlace()]);

    const service = new PlacesService(repository);
    const place = await service.findById('p001');

    expect(place?.id).toBe('p001');
    expect(place?.menuItems).toHaveLength(1);
    expect(place?.menuItems[0]?.itemId).toBe('p001-m1');
  });

  it('returns null when the place does not exist', async () => {
    const repository = buildRepository([buildPlace()]);

    const service = new PlacesService(repository);

    expect(await service.findById('p999')).toBeNull();
  });
});
