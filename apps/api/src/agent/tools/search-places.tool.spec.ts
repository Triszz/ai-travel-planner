import { describe, expect, it } from 'vitest';

import { buildOpeningHours } from '../../places/domain/opening-hours.js';
import type { MenuItem, Place } from '../../places/domain/place.js';
import type {
  PlaceSearchFilters,
  PlaceSearchResult,
  PlaceWithMenu,
} from '../../places/repositories/place.repository.js';
import { searchPlacesTool } from './search-places.tool.js';

/** Monday: 09:00-12:00 and 13:00-17:00 (a midday break); other days 09:00-17:00. */
const hours = buildOpeningHours({
  mon: [
    ['09:00', '12:00'],
    ['13:00', '17:00'],
  ],
  tue: [['09:00', '17:00']],
  wed: [['09:00', '17:00']],
  thu: [['09:00', '17:00']],
  fri: [['09:00', '17:00']],
  sat: [['09:00', '17:00']],
  sun: [['09:00', '17:00']],
});

function item(placeId: string): MenuItem {
  return {
    itemId: `${placeId}-m1`,
    placeId,
    name: 'Ticket',
    kind: 'ticket',
    priceVnd: 30_000,
  };
}

function place(id: string, overrides: Partial<Place> = {}): PlaceWithMenu {
  const base: Place = {
    id,
    name: `Place ${id}`,
    nameEn: null,
    category: 'museum',
    categoryVi: 'Bảo tàng',
    district: 'Quận 1',
    address: '1 Street',
    lat: 10.7,
    lon: 106.7,
    coordPrecision: 'poi',
    description: 'A place',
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

  return { ...base, menuItems: [item(id)] };
}

function repo(items: PlaceWithMenu[]) {
  const calls: PlaceSearchFilters[] = [];

  return {
    calls,
    search: async (filters: PlaceSearchFilters): Promise<PlaceSearchResult> => {
      calls.push(filters);

      return { items, total: items.length, limit: 50, offset: 0 };
    },
    findById: async (id: string) =>
      items.find((entry) => entry.id === id) ?? null,
  };
}

const context = { userId: 'u1', groupId: null };

describe('search_places', () => {
  it('SP-01: returns candidate places with a stable order', async () => {
    const r = repo([place('p002'), place('p001')]);
    const result = await searchPlacesTool(r).run({}, context);

    expect(result.ok && result.data.items.map((entry) => entry.id)).toEqual([
      'p001',
      'p002',
    ]);
  });

  it('SP-02: never returns a place without hours, ticket price or menu', async () => {
    const r = repo([
      place('p001'),
      place('p002', { openingHours: null }),
      place('p003', { ticketPriceVnd: -1 }),
    ]);
    const result = await searchPlacesTool(r).run({}, context);

    expect(result.ok && result.data.items.map((entry) => entry.id)).toEqual([
      'p001',
    ]);
  });

  it('SP-03: composes type, district and price level filters', async () => {
    const r = repo([place('p001')]);

    await searchPlacesTool(r).run(
      { type: 'museum', district: 'Quận 1', priceLevel: 2 },
      context,
    );

    expect(r.calls[0]).toMatchObject({
      category: 'museum',
      district: 'Quận 1',
      minPriceLevel: 2,
      maxPriceLevel: 2,
    });
  });

  it('SP-04: an opening filter honours every period, including a midday break', async () => {
    const r = repo([place('p001')]);
    const t = searchPlacesTool(r);

    // Monday 12:30 is inside the midday break, so the place is closed.
    expect(
      await t.run({ date: '2026-12-14', time: '12:30' }, context),
    ).toMatchObject({ ok: true, data: { items: [] } });

    // Monday 13:00 reopens.
    expect(
      await t.run({ date: '2026-12-14', time: '13:00' }, context),
    ).toMatchObject({ ok: true, data: { items: [{ id: 'p001' }] } });
  });

  it('SP-05: no opening status is reported without both a date and a time', async () => {
    const r = repo([place('p001')]);
    const result = await searchPlacesTool(r).run(
      { date: '2026-12-14' },
      context,
    );

    expect(r.calls[0]).not.toHaveProperty('weekday');
    // Corrected in M3-R3: the contract requires `open: boolean | null`
    // always present; without a time it is explicitly null (see R-6/SP-10).
    expect(result.ok && result.data.items[0]).toHaveProperty('open', null);
  });

  it('SP-06: an invalid filter is rejected before any lookup', async () => {
    const r = repo([place('p001')]);
    const t = searchPlacesTool(r);

    expect(t.parse({ type: 'spaceport' })).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
    expect(t.parse({ district: 'Quận 99' })).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
    expect(t.parse({ priceLevel: 9 })).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
    expect(t.parse({ setting: 'underground' })).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
    expect(r.calls).toHaveLength(0);
  });

  /**
   * PR#44: the model sent `"10:00:00"` and `"11:00:00"`. The runtime check was
   * right to reject them, but the model-facing description said nothing about
   * the format, so the only place the `HH:MM` rule existed was a runtime error.
   * These tests pin both the accepted/rejected formats and the documented text.
   */
  it('SP-13: time accepts 24-hour HH:MM only, never seconds', async () => {
    const t = searchPlacesTool(repo([place('p001')]));

    expect(
      await t.run({ date: '2026-12-14', time: '10:00' }, context),
    ).toMatchObject({ ok: true });

    for (const bad of ['10:00:00', '11:00:00', '9:00', '25:00', '10h00']) {
      expect(t.parse({ date: '2026-12-14', time: bad })).toMatchObject({
        ok: false,
        code: 'INVALID_ARGUMENTS',
      });
    }
  });

  it('SP-14: the model-facing time description states HH:MM without seconds', () => {
    const tool = searchPlacesTool(repo([]));

    expect(tool.name).toBe('search_places');
    // The hint lives in the tool description: the argument schema is typed
    // only as `string`, so nothing else tells the model the format.
    expect(tool.description).toMatch(/HH:MM/);
    expect(tool.description).toMatch(/no seconds/i);
    expect(tool.description).toMatch(/24-hour/);
  });

  it('SP-07: rejects identity arguments', () => {
    const t = searchPlacesTool(repo([]));

    expect(t.parse({ userId: 'u2' })).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
    expect(t.parse({ groupId: 'g1' })).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
  });

  it('SP-08: an empty result is a valid answer', async () => {
    const result = await searchPlacesTool(repo([])).run({}, context);

    expect(result).toEqual({ ok: true, data: { items: [], total: 0 } });
  });

  it('SP-09: a repository failure is reported, never thrown', async () => {
    const t = searchPlacesTool({
      search: async () => {
        throw new Error('db down');
      },
      findById: async () => null,
    });

    expect(await t.run({}, context)).toMatchObject({
      ok: false,
      code: 'NO_DATA',
    });
  });
});

/**
 * R-6 (M3-R1). `agent-tools-contract.md:92` documents `PlaceSummary` as
 * `{ ..., ticketPriceVnd, open: boolean | null }`: the key is always present,
 * and `null` means "no opening context was given", not "unknown, key omitted".
 * The current implementation omits the key instead (`SP-05` asserts that).
 */
describe('search_places open field (R-6)', () => {
  it('SP-10: open is present and null when no date and time were given', async () => {
    const result = await searchPlacesTool(repo([place('p001')])).run(
      {},
      context,
    );

    expect(result.ok && result.data.items[0]).toHaveProperty('open', null);
  });

  it('SP-11: open is a boolean when a date and time were given', async () => {
    const result = await searchPlacesTool(repo([place('p001')])).run(
      { date: '2026-12-14', time: '10:00' },
      context,
    );

    const first = result.ok ? result.data.items[0] : undefined;

    expect(typeof first?.open).toBe('boolean');
  });

  it('SP-12: a date without a time carries no opening claim, so open is null', async () => {
    const result = await searchPlacesTool(repo([place('p001')])).run(
      { date: '2026-12-14' },
      context,
    );

    expect(result.ok && result.data.items[0]).toHaveProperty('open', null);
  });
});
