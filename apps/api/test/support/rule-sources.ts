import type { PlaceWithMenu } from '../../src/places/repositories/place.repository.js';
import { buildTestOpeningHours } from '../../src/places/repositories/in-memory/in-memory-place.repository.js';
import type { PlanRuleSources } from '../../src/plans/domain/plan-validator.js';

/**
 * The trusted sources the M6 rules read, for the HTTP tests.
 *
 * The production binding reads `PLACE_REPOSITORY` (PostgreSQL) and the
 * reference files in `data/`. The HTTP tests run without a database, so they
 * provide controlled data here instead: the same real `DefaultPlanValidator`
 * runs, only its three lookups are deterministic fixtures.
 *
 * An M6 case seeds exactly what it needs and leaves the rest at these
 * defaults, so a test never depends on the network, a live model or the
 * published dataset.
 */
export interface TestRuleSourcesOptions {
  readonly places?: readonly PlaceWithMenu[];
  /** Minutes from one place to another; `null` means no known route. */
  readonly travelMinutes?: (from: string, to: string) => number | null;
  /** Rain chance for a date/hour; `null` means no forecast value. */
  readonly rainAt?: (date: string, hour: number) => number | null;
}

/** A place that is always open, indoor, and sells one 100,000 VND ticket. */
export function testPlace(
  id: string,
  overrides: Partial<PlaceWithMenu> = {},
): PlaceWithMenu {
  return {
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
    description: 'A test place',
    indoorOutdoor: 'indoor',
    ticketPriceVnd: 0,
    priceLevel: 1,
    typicalDurationMin: 60,
    openingHours: buildTestOpeningHours({
      mon: [{ startMinute: 0, endMinute: 1440 }],
      tue: [{ startMinute: 0, endMinute: 1440 }],
      wed: [{ startMinute: 0, endMinute: 1440 }],
      thu: [{ startMinute: 0, endMinute: 1440 }],
      fri: [{ startMinute: 0, endMinute: 1440 }],
      sat: [{ startMinute: 0, endMinute: 1440 }],
      sun: [{ startMinute: 0, endMinute: 1440 }],
    }),
    openingHoursNote: null,
    interests: [],
    sources: [],
    menuItems: [
      {
        itemId: `${id}-item`,
        placeId: id,
        name: 'Ticket',
        kind: 'ticket',
        priceVnd: 100_000,
      },
    ],
    ...overrides,
  };
}

/**
 * The default fixture: the synthetic places and items the Save suites use,
 * ten minutes between any two places, and no rain.
 */
export function createTestRuleSources(
  options: TestRuleSourcesOptions = {},
): PlanRuleSources {
  const places = new Map<string, PlaceWithMenu>();

  for (const place of options.places ?? []) {
    places.set(place.id, place);
  }

  return {
    findPlace: async (placeId) => places.get(placeId) ?? null,
    travelMinutes: async (from, to) =>
      options.travelMinutes ? options.travelMinutes(from, to) : 10,
    rainAt: async (date, hour) =>
      options.rainAt ? options.rainAt(date, hour) : 0,
  };
}
