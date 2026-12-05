import { describe, expect, it } from 'vitest';

import { buildOpeningHours } from './opening-hours.js';
import {
  hasValidOpeningHours,
  hasValidTicketPrice,
  isEligiblePlace,
  isValidMenuItem,
} from './place-eligibility.js';
import type { MenuItem, Place } from './place.js';

function buildPlace(overrides: Partial<Place> = {}): Place {
  const openingHours = buildOpeningHours({
    mon: [['10:00', '17:00']],
    tue: [],
    wed: [],
    thu: [],
    fri: [],
    sat: [],
    sun: [],
  });

  if (openingHours === null) {
    throw new Error('fixture is not a valid opening hours structure');
  }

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
    openingHours,
    openingHoursNote: null,
    interests: ['history', 'culture'],
    sources: [{ url: 'https://example.org', covers: ['hours'] }],
    ...overrides,
  };
}

function buildEmptySchedulePlace(overrides: Partial<Place> = {}): Place {
  const openingHours = buildOpeningHours({
    mon: [],
    tue: [],
    wed: [],
    thu: [],
    fri: [],
    sat: [],
    sun: [],
  });

  if (openingHours === null) {
    throw new Error('fixture is not a valid opening hours structure');
  }

  return buildPlace({ ...overrides, openingHours });
}

function buildMenuItem(overrides: Partial<MenuItem> = {}): MenuItem {
  return {
    itemId: 'p001-m1',
    placeId: 'p001',
    name: 'Vé thông thường (người lớn)',
    kind: 'ticket',
    priceVnd: 60000,
    ...overrides,
  };
}

describe('hasValidOpeningHours', () => {
  it('accepts a place with usable opening hours', () => {
    expect(hasValidOpeningHours(buildPlace())).toBe(true);
  });

  it('rejects a place without opening hours', () => {
    expect(hasValidOpeningHours(buildPlace({ openingHours: null }))).toBe(
      false,
    );
  });

  it('rejects a place whose periods are out of range', () => {
    const place = buildPlace();
    const broken = {
      ...place,
      openingHours: {
        ...place.openingHours!,
        mon: [{ startMinute: -1, endMinute: 100 }],
      },
    };

    expect(hasValidOpeningHours(broken)).toBe(false);
  });

  it('rejects a place whose whole week is closed', () => {
    expect(hasValidOpeningHours(buildEmptySchedulePlace())).toBe(false);
  });

  it('rejects a place whose only weekday has a closed day', () => {
    // A single valid period is enough; a week with none is not.
    const place = buildPlace();

    const closedWeek = {
      ...place,
      openingHours: {
        ...place.openingHours!,
        mon: [],
      },
    };

    expect(hasValidOpeningHours(closedWeek)).toBe(false);
  });

  it('accepts a place with a single valid period anywhere in the week', () => {
    const place = buildPlace();
    const sundayOnly = {
      ...place,
      openingHours: {
        ...place.openingHours!,
        mon: [],
        sun: [{ startMinute: 540, endMinute: 1320 }],
      },
    };

    expect(hasValidOpeningHours(sundayOnly)).toBe(true);
  });
});

describe('hasValidTicketPrice', () => {
  it('accepts an integer, non-negative ticket price', () => {
    expect(hasValidTicketPrice(buildPlace())).toBe(true);
    expect(hasValidTicketPrice(buildPlace({ ticketPriceVnd: 0 }))).toBe(true);
  });

  it('rejects a negative or fractional ticket price', () => {
    expect(hasValidTicketPrice(buildPlace({ ticketPriceVnd: -1 }))).toBe(false);
    expect(hasValidTicketPrice(buildPlace({ ticketPriceVnd: 1000.5 }))).toBe(
      false,
    );
  });

  it('rejects an out-of-range price level', () => {
    expect(hasValidTicketPrice(buildPlace({ priceLevel: 0 }))).toBe(false);
    expect(hasValidTicketPrice(buildPlace({ priceLevel: 5 }))).toBe(false);
  });
});

describe('isValidMenuItem', () => {
  it('accepts a named item with an integer price', () => {
    expect(isValidMenuItem(buildMenuItem())).toBe(true);
    expect(isValidMenuItem(buildMenuItem({ priceVnd: 0 }))).toBe(true);
  });

  it('rejects an item without a name or with an invalid price', () => {
    expect(isValidMenuItem(buildMenuItem({ name: '   ' }))).toBe(false);
    expect(isValidMenuItem(buildMenuItem({ priceVnd: -1 }))).toBe(false);
    expect(isValidMenuItem(buildMenuItem({ priceVnd: 10.5 }))).toBe(false);
  });

  it('rejects an item whose kind is not one of the documented kinds', () => {
    // The parser only accepts the four documented kinds, so the eligibility
    // rule applies the same set.
    expect(isValidMenuItem(buildMenuItem({ kind: 'souvenir' as never }))).toBe(
      false,
    );
    expect(isValidMenuItem(buildMenuItem({ kind: '' as never }))).toBe(false);
  });

  it('accepts every documented menu item kind', () => {
    expect(isValidMenuItem(buildMenuItem({ kind: 'ticket' }))).toBe(true);
    expect(isValidMenuItem(buildMenuItem({ kind: 'food' }))).toBe(true);
    expect(isValidMenuItem(buildMenuItem({ kind: 'drink' }))).toBe(true);
    expect(isValidMenuItem(buildMenuItem({ kind: 'service' }))).toBe(true);
  });
});

describe('isEligiblePlace', () => {
  it('accepts a complete place', () => {
    expect(isEligiblePlace(buildPlace(), [buildMenuItem()])).toBe(true);
  });

  it('rejects a place without opening hours', () => {
    expect(
      isEligiblePlace(buildPlace({ openingHours: null }), [buildMenuItem()]),
    ).toBe(false);
  });

  it('rejects a place without a valid ticket price', () => {
    expect(
      isEligiblePlace(buildPlace({ ticketPriceVnd: -1 }), [buildMenuItem()]),
    ).toBe(false);
  });

  it('rejects a place without any menu item', () => {
    expect(isEligiblePlace(buildPlace(), [])).toBe(false);
  });

  it('rejects a place whose only menu item is invalid', () => {
    expect(
      isEligiblePlace(buildPlace(), [buildMenuItem({ priceVnd: -5 })]),
    ).toBe(false);
  });

  it('accepts a place that has at least one valid menu item', () => {
    expect(
      isEligiblePlace(buildPlace(), [
        buildMenuItem({ itemId: 'p001-m1', name: '' }),
        buildMenuItem({ itemId: 'p001-m2' }),
      ]),
    ).toBe(true);
  });

  it('rejects a place whose whole week is closed', () => {
    expect(isEligiblePlace(buildEmptySchedulePlace(), [buildMenuItem()])).toBe(
      false,
    );
  });

  it('rejects a closed-week place even with a valid price and menu item', () => {
    const place = buildEmptySchedulePlace({
      ticketPriceVnd: 60000,
      priceLevel: 2,
    });

    expect(isEligiblePlace(place, [buildMenuItem()])).toBe(false);
  });
});
