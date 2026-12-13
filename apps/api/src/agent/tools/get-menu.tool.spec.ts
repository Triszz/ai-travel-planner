import { describe, expect, it } from 'vitest';

import { buildOpeningHours } from '../../places/domain/opening-hours.js';
import type { MenuItem, Place } from '../../places/domain/place.js';
import type { PlaceWithMenu } from '../../places/repositories/place.repository.js';
import { getMenuTool } from './get-menu.tool.js';

const hours = buildOpeningHours({
  mon: [['09:00', '17:00']],
  tue: [['09:00', '17:00']],
  wed: [['09:00', '17:00']],
  thu: [['09:00', '17:00']],
  fri: [['09:00', '17:00']],
  sat: [['09:00', '17:00']],
  sun: [['09:00', '17:00']],
});

function item(itemId: string, priceVnd = 50_000): MenuItem {
  return {
    itemId,
    placeId: 'p001',
    name: `Item ${itemId}`,
    kind: 'food',
    priceVnd,
  };
}

function place(
  menuItems: MenuItem[],
  overrides: Partial<Place> = {},
): PlaceWithMenu {
  const base: Place = {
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

  return { ...base, menuItems };
}

const context = { userId: 'u1', groupId: null };

describe('get_menu', () => {
  it('GM-01: returns every stored item in itemId order with prices', async () => {
    const p = place([item('p001-m2'), item('p001-m1')]);
    const result = await getMenuTool(async () => p).run(
      { place: 'p001' },
      context,
    );

    expect(result).toEqual({
      ok: true,
      data: {
        placeId: 'p001',
        items: [
          {
            itemId: 'p001-m1',
            name: 'Item p001-m1',
            kind: 'food',
            priceVnd: 50_000,
          },
          {
            itemId: 'p001-m2',
            name: 'Item p001-m2',
            kind: 'food',
            priceVnd: 50_000,
          },
        ],
      },
    });
  });

  it('GM-02: an unknown place is NOT_FOUND', async () => {
    const t = getMenuTool(async () => null);

    expect(await t.run({ place: 'p999' }, context)).toMatchObject({
      ok: false,
      code: 'NOT_FOUND',
    });
  });

  it('GM-03: a place with no menu is NOT_CANDIDATE', async () => {
    const t = getMenuTool(async () => place([]));

    expect(await t.run({ place: 'p001' }, context)).toMatchObject({
      ok: false,
      code: 'NOT_CANDIDATE',
    });
  });

  it('GM-04: an ineligible place is NOT_CANDIDATE', async () => {
    const t = getMenuTool(async () =>
      place([item('p001-m1')], { openingHours: null }),
    );

    expect(await t.run({ place: 'p001' }, context)).toMatchObject({
      ok: false,
      code: 'NOT_CANDIDATE',
    });
  });

  it('GM-05: an invalid item is dropped, never returned with a bad price', async () => {
    const p = place([item('p001-m1'), item('p001-m2', -1)]);
    const result = await getMenuTool(async () => p).run(
      { place: 'p001' },
      context,
    );

    expect(result.ok && result.data.items.map((entry) => entry.itemId)).toEqual(
      ['p001-m1'],
    );
  });

  it('GM-06: rejects a missing, empty or identity argument', () => {
    const t = getMenuTool(async () => null);

    expect(t.parse({})).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });
    expect(t.parse({ place: '  ' })).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
    expect(t.parse({ place: 'p001', userId: 'u2' })).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
    expect(t.parse({ place: 'p001', groupId: 'g1' })).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
  });

  it('GM-07: a repository failure is reported, never thrown', async () => {
    const t = getMenuTool(async () => {
      throw new Error('db down');
    });

    expect(await t.run({ place: 'p001' }, context)).toMatchObject({
      ok: false,
      code: 'NO_DATA',
    });
  });
});
