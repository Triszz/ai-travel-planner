import { describe, expect, it } from 'vitest';

import {
  DatasetValidationError,
  parseDataset,
  parseMenuItem,
  parsePlace,
} from './dataset-parser.js';

function validPlace(overrides: Record<string, unknown> = {}) {
  return {
    id: 'p001',
    name: 'Bảo tàng Chứng tích Chiến tranh',
    name_en: 'War Remnants Museum',
    category: 'museum',
    category_vi: 'Bảo tàng',
    district: 'Quận 3',
    address: '28 Võ Văn Tần, Quận 3, TP.HCM',
    lat: 10.7795,
    lon: 106.692,
    coord_precision: 'poi',
    description: 'Bảo tàng trưng bày hình ảnh, hiện vật.',
    indoor_outdoor: 'indoor',
    ticket_price_vnd: 60000,
    price_level: 2,
    typical_duration_min: 120,
    opening_hours: {
      mon: [['10:00', '17:00']],
      tue: [],
      wed: [],
      thu: [],
      fri: [],
      sat: [],
      sun: [],
    },
    opening_hours_note: null,
    interests: ['history', 'culture'],
    sources: [{ url: 'https://example.org', covers: ['hours'] }],
    ...overrides,
  };
}

function validMenuItem(overrides: Record<string, unknown> = {}) {
  return {
    item_id: 'p001-m1',
    place_id: 'p001',
    name: 'Vé thông thường (người lớn)',
    kind: 'ticket',
    price_vnd: 60000,
    ...overrides,
  };
}

describe('parsePlace', () => {
  it('parses a valid place and preserves its source id', () => {
    const place = parsePlace(validPlace(), 0);

    expect(place.id).toBe('p001');
    expect(place.name).toBe('Bảo tàng Chứng tích Chiến tranh');
    expect(place.ticketPriceVnd).toBe(60000);
    expect(place.priceLevel).toBe(2);
    expect(place.district).toBe('Quận 3');
  });

  it('normalizes the opening hours into minutes', () => {
    const place = parsePlace(
      validPlace({
        opening_hours: {
          mon: [['10:00', '25:00']],
          tue: [],
          wed: [],
          thu: [],
          fri: [],
          sat: [],
          sun: [],
        },
      }),
      0,
    );

    expect(place.openingHours?.mon).toEqual([
      { startMinute: 600, endMinute: 1500 },
    ]);
  });

  it('rejects an unknown category', () => {
    expect(() => parsePlace(validPlace({ category: 'spaceport' }), 0)).toThrow(
      DatasetValidationError,
    );
  });

  it('rejects an unknown district', () => {
    expect(() => parsePlace(validPlace({ district: 'Quận 99' }), 0)).toThrow(
      DatasetValidationError,
    );
  });

  it('rejects a fractional ticket price', () => {
    expect(() =>
      parsePlace(validPlace({ ticket_price_vnd: 60000.5 }), 0),
    ).toThrow(DatasetValidationError);
  });

  it('rejects a negative ticket price', () => {
    expect(() => parsePlace(validPlace({ ticket_price_vnd: -1 }), 0)).toThrow(
      DatasetValidationError,
    );
  });

  it('rejects a price level outside the documented range', () => {
    expect(() => parsePlace(validPlace({ price_level: 5 }), 0)).toThrow(
      DatasetValidationError,
    );
  });

  it('rejects a malformed id', () => {
    expect(() => parsePlace(validPlace({ id: 'place-1' }), 0)).toThrow(
      DatasetValidationError,
    );
  });

  it('rejects a missing name', () => {
    expect(() => parsePlace(validPlace({ name: '' }), 0)).toThrow(
      DatasetValidationError,
    );
  });

  it('rejects a place without sources', () => {
    expect(() => parsePlace(validPlace({ sources: [] }), 0)).toThrow(
      DatasetValidationError,
    );
  });

  it('rejects a non-object record', () => {
    expect(() => parsePlace('p001', 0)).toThrow(DatasetValidationError);
  });

  it('rejects overlapping opening periods on the same weekday', () => {
    expect(() =>
      parsePlace(
        validPlace({
          opening_hours: {
            mon: [
              ['06:00', '12:00'],
              ['10:00', '15:00'],
            ],
            tue: [],
            wed: [],
            thu: [],
            fri: [],
            sat: [],
            sun: [],
          },
        }),
        0,
      ),
    ).toThrow(DatasetValidationError);
  });

  it('names the place and the weekday of an overlapping period', () => {
    let error: unknown;

    try {
      parsePlace(
        validPlace({
          id: 'p042',
          opening_hours: {
            mon: [
              ['06:00', '12:00'],
              ['10:00', '15:00'],
            ],
            tue: [],
            wed: [],
            thu: [],
            fri: [],
            sat: [],
            sun: [],
          },
        }),
        0,
      );
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(DatasetValidationError);

    const validationError = error as DatasetValidationError;

    expect(validationError.recordId).toBe('p042');
    expect(validationError.field).toContain('mon');
    expect(validationError.message).toContain('overlap');
  });

  it('accepts adjacent opening periods that touch but do not overlap', () => {
    const place = parsePlace(
      validPlace({
        opening_hours: {
          mon: [
            ['06:00', '11:00'],
            ['11:00', '15:00'],
          ],
          tue: [],
          wed: [],
          thu: [],
          fri: [],
          sat: [],
          sun: [],
        },
      }),
      0,
    );

    expect(place.openingHours?.mon).toEqual([
      { startMinute: 360, endMinute: 660 },
      { startMinute: 660, endMinute: 900 },
    ]);
  });

  it('accepts a place with a midday break', () => {
    const place = parsePlace(
      validPlace({
        opening_hours: {
          mon: [
            ['06:00', '11:00'],
            ['14:00', '20:00'],
          ],
          tue: [],
          wed: [],
          thu: [],
          fri: [],
          sat: [],
          sun: [],
        },
      }),
      0,
    );

    expect(place.openingHours?.mon).toHaveLength(2);
  });
});

describe('parseMenuItem', () => {
  it('parses a valid menu item and preserves its source id', () => {
    const item = parseMenuItem(validMenuItem(), 0);

    expect(item.itemId).toBe('p001-m1');
    expect(item.placeId).toBe('p001');
    expect(item.kind).toBe('ticket');
    expect(item.priceVnd).toBe(60000);
  });

  it('rejects an unknown kind', () => {
    expect(() => parseMenuItem(validMenuItem({ kind: 'souvenir' }), 0)).toThrow(
      DatasetValidationError,
    );
  });

  it('rejects a negative price', () => {
    expect(() => parseMenuItem(validMenuItem({ price_vnd: -1 }), 0)).toThrow(
      DatasetValidationError,
    );
  });
});

describe('parseDataset', () => {
  it('parses a valid dataset', () => {
    const dataset = parseDataset([validPlace()], [validMenuItem()]);

    expect(dataset.places).toHaveLength(1);
    expect(dataset.menuItems).toHaveLength(1);
  });

  it('rejects a menu item that references an unknown place', () => {
    expect(() =>
      parseDataset([validPlace()], [validMenuItem({ place_id: 'p999' })]),
    ).toThrow(DatasetValidationError);
  });

  it('rejects duplicated place ids', () => {
    expect(() =>
      parseDataset([validPlace(), validPlace()], [validMenuItem()]),
    ).toThrow(DatasetValidationError);
  });

  it('rejects duplicated menu item ids', () => {
    expect(() =>
      parseDataset([validPlace()], [validMenuItem(), validMenuItem()]),
    ).toThrow(DatasetValidationError);
  });

  it('rejects a non-array root', () => {
    expect(() => parseDataset({}, [])).toThrow(DatasetValidationError);
  });
});
