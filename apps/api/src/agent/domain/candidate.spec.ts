import { describe, expect, it } from 'vitest';

import { buildOpeningHours } from '../../places/domain/opening-hours.js';
import type { MenuItem, Place } from '../../places/domain/place.js';
import { isCandidatePlace, menuOf } from './candidate.js';

const hours = buildOpeningHours({
  mon: [['09:00', '17:00']],
  tue: [['09:00', '17:00']],
  wed: [['09:00', '17:00']],
  thu: [['09:00', '17:00']],
  fri: [['09:00', '17:00']],
  sat: [['09:00', '17:00']],
  sun: [['09:00', '17:00']],
});

function place(overrides: Partial<Place> = {}): Place {
  return {
    id: 'p001',
    name: 'Museum',
    nameEn: null,
    category: 'museum',
    categoryVi: 'Bảo tàng',
    district: 'Quận 1',
    address: '1 Street',
    lat: 10.7,
    lon: 106.7,
    coordPrecision: 'poi',
    description: 'A museum',
    indoorOutdoor: 'indoor',
    ticketPriceVnd: 60_000,
    priceLevel: 2,
    typicalDurationMin: 60,
    openingHours: hours,
    openingHoursNote: null,
    interests: [],
    sources: [],
    ...overrides,
  };
}

function item(overrides: Partial<MenuItem> = {}): MenuItem {
  return {
    itemId: 'p001-m1',
    placeId: 'p001',
    name: 'Ticket',
    kind: 'ticket',
    priceVnd: 60_000,
    ...overrides,
  };
}

describe('isCandidatePlace', () => {
  it('CD-01: a place with hours, a ticket price and a menu is a candidate', () => {
    expect(isCandidatePlace(place(), [item()])).toBe(true);
  });

  it('CD-02: no opening hours excludes the place', () => {
    expect(isCandidatePlace(place({ openingHours: null }), [item()])).toBe(
      false,
    );
  });

  it('CD-03: an empty menu excludes the place', () => {
    expect(isCandidatePlace(place(), [])).toBe(false);
  });

  it('CD-04: an invalid menu item excludes the place', () => {
    expect(isCandidatePlace(place(), [item({ priceVnd: -1 })])).toBe(false);
  });

  it('CD-05: a closed-for-the-week place is excluded', () => {
    const closed = buildOpeningHours({
      mon: [],
      tue: [],
      wed: [],
      thu: [],
      fri: [],
      sat: [],
      sun: [],
    });

    expect(isCandidatePlace(place({ openingHours: closed }), [item()])).toBe(
      false,
    );
  });
});

describe('menuOf', () => {
  it('CD-06: returns every stored item in ascending itemId order', () => {
    const items = [
      item({ itemId: 'p001-m3' }),
      item({ itemId: 'p001-m1' }),
      item({ itemId: 'p001-m2' }),
    ];

    expect(menuOf(items).map((entry) => entry.itemId)).toEqual([
      'p001-m1',
      'p001-m2',
      'p001-m3',
    ]);
  });

  it('CD-07: hides nothing and invents nothing', () => {
    const items = [item({ itemId: 'p001-m1' }), item({ itemId: 'p001-m2' })];

    expect(menuOf(items)).toHaveLength(2);
  });

  it('CD-08: drops an invalid item rather than returning a bad price', () => {
    const items = [
      item({ itemId: 'p001-m1' }),
      item({ itemId: 'p001-m2', priceVnd: -5 }),
    ];

    expect(menuOf(items).map((entry) => entry.itemId)).toEqual(['p001-m1']);
  });

  it('CD-09: does not mutate the input array', () => {
    const items = [item({ itemId: 'p001-m2' }), item({ itemId: 'p001-m1' })];
    const before = items.map((entry) => entry.itemId);

    menuOf(items);

    expect(items.map((entry) => entry.itemId)).toEqual(before);
  });
});
