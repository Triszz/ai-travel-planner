import { describe, expect, it } from 'vitest';

import { buildOpeningHours } from '../../places/domain/opening-hours.js';
import type { MenuItem, Place } from '../../places/domain/place.js';
import type { PlaceWithMenu } from '../../places/repositories/place.repository.js';
import {
  PLAN_RULE_NAMES,
  checkPlanRules,
  type PlanRuleRequest,
  type PlanRuleSources,
} from './plan-rules.js';

/**
 * R-1 and R-8 (M3-R1 remediation).
 *
 * The contract requires `validate_plan` to report the evaluator's rule names
 * (`docs/contract/agent-tools-contract.md:148`), and `M3_DESIGN.md:331-344`
 * maps each rule to its data source and check. The repository has no
 * `agent/domain/plan-rules.ts`, and `validate_plan` delegates to the M2
 * `DefaultPlanValidator`, which only knows `SCHEDULE_INVALID`,
 * `GROUP_BUDGET_EXCEEDED` and `BUDGET_EXCEEDED`
 * (`plan-validator.impl.ts:36,60,68`).
 *
 * These tests describe the rule layer the design already specifies. No new
 * business threshold is invented: every constant below comes from
 * `travel-eval/eval.mjs` (`RULES` and `limitOf`), the published evaluator.
 *
 * - rain above 60% is refused; exactly 60% is allowed.
 * - a stop may end exactly at closing.
 * - the forecast window is 7 days, `asOf` being day 1.
 * - every requested date needs at least one stop.
 * - at a place with no ticket, every member must choose an item.
 * - the cap rule is the lowest non-null cap among active members.
 * - a member in `for` pays the full item price; it is never divided (D1).
 */

const VALID_DATE = '2026-12-14'; // Monday
const VALID_DATE_2 = '2026-12-15'; // Tuesday

/** Monday to Sunday, 09:00-17:00, except where a test overrides one day. */
function hours(overrides: Record<string, [string, string][]> = {}) {
  return buildOpeningHours({
    mon: overrides.mon ?? [['09:00', '17:00']],
    tue: overrides.tue ?? [['09:00', '17:00']],
    wed: overrides.wed ?? [['09:00', '17:00']],
    thu: overrides.thu ?? [['09:00', '17:00']],
    fri: overrides.fri ?? [['09:00', '17:00']],
    sat: overrides.sat ?? [['09:00', '17:00']],
    sun: overrides.sun ?? [['09:00', '17:00']],
  });
}

function menuItem(
  placeId: string,
  itemId: string,
  priceVnd: number,
  kind: MenuItem['kind'] = 'ticket',
): MenuItem {
  return { itemId, placeId, name: itemId, kind, priceVnd };
}

function place(
  id: string,
  overrides: Partial<Place> = {},
  menuItems: MenuItem[] = [menuItem(id, `${id}-m1`, 60_000)],
): PlaceWithMenu {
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
    openingHours: hours(),
    openingHoursNote: null,
    interests: [],
    sources: [],
    ...overrides,
  };

  return { ...base, menuItems };
}

/** The request context of one authenticated run, as D3 defines it. */
function request(overrides: Partial<PlanRuleRequest> = {}): PlanRuleRequest {
  return {
    asOf: VALID_DATE,
    dates: [VALID_DATE],
    hours: { from: '09:00', to: '17:00' },
    startingPoint: 'p001',
    budget: { kind: 'group', groupTotalVnd: 5_000_000 },
    members: [
      { alias: 'me', userId: 'u1', capVnd: null },
      { alias: 'm1', userId: 'u2', capVnd: null },
    ],
    ...overrides,
  };
}

interface SourceOptions {
  places?: PlaceWithMenu[];
  /** `from|to` -> minutes, or null for "no known route". */
  travel?: Record<string, number | null>;
  /** `date|hour` -> rain percent, or null for "no data". */
  rain?: Record<string, number | null>;
}

function sources(options: SourceOptions = {}): PlanRuleSources {
  const places = new Map(
    (options.places ?? [place('p001'), place('p002')]).map((entry) => [
      entry.id,
      entry,
    ]),
  );

  return {
    findPlace: async (placeId) => places.get(placeId) ?? null,
    travelMinutes: async (from, to) => {
      const key = `${from}|${to}`;

      return options.travel && key in options.travel
        ? (options.travel[key] ?? null)
        : 10;
    },
    rainAt: async (date, hour) => {
      const key = `${date}|${hour}`;

      return options.rain && key in options.rain
        ? (options.rain[key] ?? null)
        : 0;
    },
  };
}

function stop(
  overrides: Partial<{
    date: string;
    place: string;
    start: string;
    end: string;
    items: { item: string; qty?: number; for?: string[] }[];
  }> = {},
) {
  return {
    date: VALID_DATE,
    place: 'p001',
    start: '10:00',
    end: '11:00',
    items: [{ item: 'p001-m1', for: ['me', 'm1'] }],
    ...overrides,
  };
}

async function rules(
  stops: unknown[],
  requestOverrides: Partial<PlanRuleRequest> = {},
  sourceOptions: SourceOptions = {},
) {
  const result = await checkPlanRules(
    stops,
    request(requestOverrides),
    sources(sourceOptions),
  );

  return result.violations;
}

function ruleNames(violations: readonly { rule: string }[]): string[] {
  return violations.map((violation) => violation.rule).sort();
}

describe('plan rule vocabulary (R-1)', () => {
  it('RP-00: exposes exactly the thirteen contract rule names', () => {
    expect([...PLAN_RULE_NAMES].sort()).toEqual(
      [
        'CLOSED',
        'EMPTY_DAY',
        'ITEM_NOT_FOUND',
        'NO_ITEM',
        'OUTSIDE_REQUEST',
        'OVER_AMOUNT',
        'OVER_CAP',
        'OVER_TOTAL',
        'PLACE_NOT_CANDIDATE',
        'PLACE_NOT_FOUND',
        'RAIN',
        'SCHEMA',
        'TRAVEL_TIME',
      ].sort(),
    );
  });
});

describe('plan rules: shape and existence', () => {
  it('RP-01: a valid plan has no violations', async () => {
    expect(await rules([stop()])).toEqual([]);
  });

  it('RP-02: an unknown place is PLACE_NOT_FOUND', async () => {
    expect(ruleNames(await rules([stop({ place: 'p999' })]))).toEqual([
      'PLACE_NOT_FOUND',
    ]);
  });

  it('RP-03: a place with no opening hours is PLACE_NOT_CANDIDATE', async () => {
    const noHours = place('p001', { openingHours: null });

    expect(
      ruleNames(await rules([stop()], {}, { places: [noHours] })),
    ).toContain('PLACE_NOT_CANDIDATE');
  });

  it('RP-04: an item that is not on the menu is ITEM_NOT_FOUND', async () => {
    expect(
      ruleNames(await rules([stop({ items: [{ item: 'p001-m9' }] })])),
    ).toEqual(['ITEM_NOT_FOUND']);
  });

  it('RP-05: an item belonging to another place is ITEM_NOT_FOUND', async () => {
    const both = [
      place('p001'),
      place('p002', {}, [menuItem('p002', 'p002-m1', 60_000)]),
    ];

    expect(
      ruleNames(
        await rules(
          [stop({ items: [{ item: 'p002-m1' }] })],
          {},
          {
            places: both,
          },
        ),
      ),
    ).toEqual(['ITEM_NOT_FOUND']);
  });

  it('RP-06: at a free place, a member who chooses nothing is NO_ITEM', async () => {
    const free = place('p001', { ticketPriceVnd: 0 }, [
      menuItem('p001', 'p001-m1', 30_000, 'ticket'),
    ]);

    const violations = await rules(
      [stop({ items: [{ item: 'p001-m1', for: ['me'] }] })],
      {},
      { places: [free] },
    );

    expect(ruleNames(violations)).toContain('NO_ITEM');
    expect(violations.find((entry) => entry.rule === 'NO_ITEM')).toMatchObject({
      memberId: 'm1',
    });
  });
});

/**
 * D-3 (M3-R4 audit): the `NO_ITEM` gate must not read the dataset's
 * `ticket_price_vnd`.
 *
 * The evaluator's shared-data projection hardcodes the planning
 * representation's ticket price to zero and moves the real field to
 * `entryPrice` (`travel-eval/eval.mjs:180-181`):
 *
 *     return { id: p.id, ..., ticketPrice: 0, entryPrice: p.ticket_price_vnd ?? null, ... };
 *
 * so the *only* gate the evaluator can apply is (`eval.mjs:498`):
 *
 *     if (RULES.requireItemPerMember && !p.notCandidate && p.ticketPrice === 0)
 *
 * For every place in the shared dataset that condition is true, whatever
 * `ticket_price_vnd` says. Gating production on `ticketPriceVnd === 0` made the
 * rule apply to the 0-ticket places only, so a member who selected nothing at a
 * paid place produced no violation where the evaluator reports `NO_ITEM`.
 */
describe('plan rules: NO_ITEM parity with the evaluator (D-3)', () => {
  /** A place whose dataset ticket price is `ticketPriceVnd`. */
  function ticketed(ticketPriceVnd: number, itemPriceVnd = 30_000) {
    return place('p001', { ticketPriceVnd }, [
      menuItem('p001', 'p001-m1', itemPriceVnd, 'ticket'),
    ]);
  }

  it('RP-35: a paid place with nothing chosen is NO_ITEM, like the evaluator', async () => {
    const violations = await rules(
      [stop({ items: [] })],
      {},
      { places: [ticketed(60_000)] },
    );

    // Nothing is chosen: both members are reported, not just the one the
    // ticket payment would have covered.
    expect(
      violations
        .filter((entry) => entry.rule === 'NO_ITEM')
        .map((entry) => entry.memberId)
        .sort(),
    ).toEqual(['m1', 'me']);
  });

  it('RP-36: an expensive-ticket place behaves the same way', async () => {
    const violations = await rules(
      [stop({ items: [] })],
      {},
      { places: [ticketed(350_000)] },
    );

    expect(violations.filter((entry) => entry.rule === 'NO_ITEM')).toHaveLength(
      2,
    );
  });

  it('RP-37: an empty item list is NO_ITEM at any ticket price', async () => {
    for (const ticketPriceVnd of [0, 60_000, 350_000]) {
      const violations = await rules(
        [stop({ items: [] })],
        {},
        { places: [ticketed(ticketPriceVnd)] },
      );

      expect(
        violations.filter((entry) => entry.rule === 'NO_ITEM'),
        `ticket_price_vnd=${ticketPriceVnd}`,
      ).toHaveLength(2);
    }
  });

  it('RP-38: a non-empty item list for every member is never NO_ITEM', async () => {
    for (const ticketPriceVnd of [0, 60_000, 350_000]) {
      const violations = await rules(
        [stop({ items: [{ item: 'p001-m1', for: ['me', 'm1'] }] })],
        {},
        { places: [ticketed(ticketPriceVnd)] },
      );

      expect(
        violations.filter((entry) => entry.rule === 'NO_ITEM'),
        `ticket_price_vnd=${ticketPriceVnd}`,
      ).toHaveLength(0);
    }
  });

  it('RP-39: an item for another member does not count as this member choosing', async () => {
    const violations = await rules(
      [stop({ items: [{ item: 'p001-m1', for: ['m1'] }] })],
      {},
      { places: [ticketed(60_000)] },
    );

    expect(
      violations
        .filter((entry) => entry.rule === 'NO_ITEM')
        .map((entry) => entry.memberId),
    ).toEqual(['me']);
  });

  it('RP-40: a non-candidate place is PLACE_NOT_CANDIDATE, not NO_ITEM', async () => {
    // `!p.notCandidate` is part of the evaluator's gate, so a place that is not
    // a candidate cannot also be a missing-item problem.
    const noMenu = place('p001', { ticketPriceVnd: 60_000 }, []);

    const violations = await rules(
      [stop({ items: [] })],
      {},
      { places: [noMenu] },
    );

    expect(ruleNames(violations)).toContain('PLACE_NOT_CANDIDATE');
    expect(ruleNames(violations)).not.toContain('NO_ITEM');
  });
});

describe('plan rules: request window', () => {
  it('RP-07: a date that was not requested is OUTSIDE_REQUEST', async () => {
    expect(ruleNames(await rules([stop({ date: VALID_DATE_2 })]))).toContain(
      'OUTSIDE_REQUEST',
    );
  });

  it('RP-08: a stop outside the requested hours is OUTSIDE_REQUEST', async () => {
    const violations = await rules([stop({ start: '08:00', end: '09:30' })], {
      hours: { from: '09:00', to: '17:00' },
    });

    // Corrected in M3-R3: the evaluator aggregates violations, and this stop
    // also starts before the place opens (09:00), so CLOSED accompanies
    // OUTSIDE_REQUEST. The requirement under test is OUTSIDE_REQUEST.
    expect(ruleNames(violations)).toContain('OUTSIDE_REQUEST');
  });
});

describe('plan rules: opening hours (R-8)', () => {
  it('RP-09: a stop outside every period is CLOSED', async () => {
    expect(
      ruleNames(await rules([stop({ start: '18:00', end: '19:00' })])),
    ).toContain('CLOSED');
  });

  it('RP-10: starting exactly at opening is allowed', async () => {
    const violations = await rules([stop({ start: '09:00', end: '10:00' })]);

    expect(ruleNames(violations)).not.toContain('CLOSED');
  });

  it('RP-11: ending exactly at closing is allowed', async () => {
    const violations = await rules([stop({ start: '16:00', end: '17:00' })]);

    expect(ruleNames(violations)).not.toContain('CLOSED');
  });

  it('RP-12: a stop must fit inside one period, not across a midday break', async () => {
    const midday = place('p001', {
      openingHours: hours({
        mon: [
          ['09:00', '12:00'],
          ['13:00', '17:00'],
        ],
      }),
    });

    const inside = await rules(
      [stop({ start: '09:30', end: '11:00' })],
      {},
      { places: [midday] },
    );
    const acrossTheBreak = await rules(
      [stop({ start: '11:30', end: '13:30' })],
      {},
      { places: [midday] },
    );

    expect(ruleNames(inside)).not.toContain('CLOSED');
    expect(ruleNames(acrossTheBreak)).toContain('CLOSED');
  });

  it('RP-13: a period that crosses midnight keeps its own weekday open', async () => {
    const overnight = place('p001', {
      openingHours: hours({ mon: [['17:00', '26:00']] }),
    });

    const late = await rules(
      [stop({ start: '23:00', end: '24:00' })],
      {},
      { places: [overnight] },
    );
    const early = await rules(
      [stop({ start: '08:00', end: '09:00' })],
      {},
      { places: [overnight] },
    );

    expect(ruleNames(late)).not.toContain('CLOSED');
    expect(ruleNames(early)).toContain('CLOSED');
  });
});

describe('plan rules: travel time', () => {
  it('RP-14: a gap shorter than the motorbike time is TRAVEL_TIME', async () => {
    const violations = await rules(
      [
        stop({ place: 'p001', start: '10:00', end: '11:00' }),
        stop({
          place: 'p002',
          start: '11:05',
          end: '12:00',
          items: [{ item: 'p002-m1', for: ['me', 'm1'] }],
        }),
      ],
      {},
      { travel: { 'p001|p002': 30 } },
    );

    expect(ruleNames(violations)).toContain('TRAVEL_TIME');
  });

  it('RP-15: a gap exactly equal to the travel time is allowed', async () => {
    const violations = await rules(
      [
        stop({ place: 'p001', start: '10:00', end: '11:00' }),
        stop({
          place: 'p002',
          start: '11:30',
          end: '12:30',
          items: [{ item: 'p002-m1', for: ['me', 'm1'] }],
        }),
      ],
      {},
      { travel: { 'p001|p002': 30 } },
    );

    expect(ruleNames(violations)).not.toContain('TRAVEL_TIME');
  });

  it('RP-16: no travel data is TRAVEL_TIME, never an assumed 0 minutes', async () => {
    const violations = await rules(
      [
        stop({ place: 'p001', start: '10:00', end: '11:00' }),
        stop({
          place: 'p002',
          start: '11:05',
          end: '12:00',
          items: [{ item: 'p002-m1', for: ['me', 'm1'] }],
        }),
      ],
      {},
      { travel: { 'p001|p002': null } },
    );

    expect(ruleNames(violations)).toContain('TRAVEL_TIME');
  });
});

describe('plan rules: rain', () => {
  const outdoor = place('p001', { indoorOutdoor: 'outdoor' });

  it('RP-17: an outdoor stop above 60% is RAIN', async () => {
    const violations = await rules(
      [stop({ start: '10:00', end: '11:00' })],
      {},
      { places: [outdoor], rain: { [`${VALID_DATE}|10`]: 61 } },
    );

    expect(ruleNames(violations)).toContain('RAIN');
  });

  it('RP-18: exactly 60% is allowed', async () => {
    const violations = await rules(
      [stop({ start: '10:00', end: '11:00' })],
      {},
      { places: [outdoor], rain: { [`${VALID_DATE}|10`]: 60 } },
    );

    expect(ruleNames(violations)).not.toContain('RAIN');
  });

  it('RP-19: an indoor stop is never a rain violation', async () => {
    const violations = await rules(
      [stop({ start: '10:00', end: '11:00' })],
      {},
      { rain: { [`${VALID_DATE}|10`]: 95 } },
    );

    expect(ruleNames(violations)).not.toContain('RAIN');
  });

  it('RP-20: the rule only applies inside the 7-day forecast window', async () => {
    const lastDay = '2026-12-20';
    const outside = '2026-12-21';

    const insideWindow = await rules(
      [stop({ date: lastDay, start: '10:00', end: '11:00' })],
      { dates: [lastDay] },
      { places: [outdoor], rain: { [`${lastDay}|10`]: 90 } },
    );
    const outsideWindow = await rules(
      [stop({ date: outside, start: '10:00', end: '11:00' })],
      { dates: [outside] },
      { places: [outdoor], rain: { [`${outside}|10`]: 90 } },
    );

    expect(ruleNames(insideWindow)).toContain('RAIN');
    expect(ruleNames(outsideWindow)).not.toContain('RAIN');
  });

  it('RP-21: missing weather data never invents rain', async () => {
    const violations = await rules(
      [stop({ start: '10:00', end: '11:00' })],
      {},
      { places: [outdoor], rain: { [`${VALID_DATE}|10`]: null } },
    );

    expect(ruleNames(violations)).not.toContain('RAIN');
  });
});

describe('plan rules: money', () => {
  it('RP-22: a group total above the group budget is OVER_TOTAL', async () => {
    const violations = await rules([stop()], {
      budget: { kind: 'group', groupTotalVnd: 100_000 },
    });

    expect(ruleNames(violations)).toEqual(['OVER_TOTAL']);
  });

  it('RP-23: a member above the lowest cap is OVER_CAP', async () => {
    const violations = await rules([stop()], {
      budget: { kind: 'group', groupTotalVnd: 5_000_000 },
      members: [
        { alias: 'me', userId: 'u1', capVnd: 500_000 },
        { alias: 'm1', userId: 'u2', capVnd: 50_000 },
      ],
    });

    // Corrected in M3-R3: both members spend 60_000 against the lowest cap
    // 50_000, so the evaluator emits one OVER_CAP per over-limit member.
    expect(ruleNames(violations)).toEqual(['OVER_CAP', 'OVER_CAP']);
    expect(violations.find((entry) => entry.rule === 'OVER_CAP')).toMatchObject(
      { memberId: 'me' },
    );
    expect(violations.filter((e) => e.rule === 'OVER_CAP')).toHaveLength(2);
  });

  it('RP-24: an individual budget exceeded is OVER_AMOUNT', async () => {
    // Corrected in M3-R3: the individual request has one member (`me`), so the
    // stop may only name `me`; naming `m1` is a SCHEMA violation (eval.mjs:425)
    // and would mask the money rule under test.
    const violations = await rules(
      [stop({ items: [{ item: 'p001-m1', for: ['me'] }] })],
      {
        budget: { kind: 'individual', amountVnd: 50_000 },
        members: [{ alias: 'me', userId: 'u1', capVnd: null }],
      },
    );

    expect(ruleNames(violations)).toEqual(['OVER_AMOUNT']);
  });

  it('RP-25: spending exactly at the cap is allowed', async () => {
    const violations = await rules([stop()], {
      budget: { kind: 'group', groupTotalVnd: 5_000_000 },
      members: [
        { alias: 'me', userId: 'u1', capVnd: 60_000 },
        { alias: 'm1', userId: 'u2', capVnd: 60_000 },
      ],
    });

    expect(violations).toEqual([]);
  });

  it('RP-26: each member in for pays the full price, never a divided share', async () => {
    const violations = await rules([stop()], {
      budget: { kind: 'group', groupTotalVnd: 5_000_000 },
      members: [
        { alias: 'me', userId: 'u1', capVnd: 59_999 },
        { alias: 'm1', userId: 'u2', capVnd: 59_999 },
      ],
    });

    // Corrected in M3-R3: both pay the full 60_000 (never a divided 30_000),
    // so both exceed the 59_999 lowest cap — one OVER_CAP each.
    expect(ruleNames(violations)).toEqual(['OVER_CAP', 'OVER_CAP']);
  });

  it('RP-27: arithmetic stays in whole VND', async () => {
    const violations = await rules(
      [
        stop({
          items: [
            { item: 'p001-m1', qty: 3, for: ['me'] },
            { item: 'p001-m1', qty: 1, for: ['m1'] },
          ],
        }),
      ],
      {
        budget: { kind: 'group', groupTotalVnd: 5_000_000 },
        members: [
          { alias: 'me', userId: 'u1', capVnd: 180_000 },
          { alias: 'm1', userId: 'u2', capVnd: null },
        ],
      },
    );

    // 3 x 60,000 = 180,000 exactly at the cap, so no OVER_CAP: whole VND, no
    // rounding. Both members choose an item, so no NO_ITEM either (D-3).
    expect(violations).toEqual([]);
  });
});

describe('plan rules: empty day', () => {
  it('RP-28: a requested date with no stop is EMPTY_DAY', async () => {
    const violations = await rules([stop({ date: VALID_DATE })], {
      dates: [VALID_DATE, VALID_DATE_2],
    });

    expect(ruleNames(violations)).toEqual(['EMPTY_DAY']);
    expect(
      violations.find((entry) => entry.rule === 'EMPTY_DAY'),
    ).toMatchObject({ stop: null });
  });
});

describe('plan rules: schema first', () => {
  it('RP-29: a malformed stop is SCHEMA, checked before any rule', async () => {
    const violations = await rules([
      { ...stop(), start: '9:00' },
      stop({ place: 'p999', date: VALID_DATE }),
    ]);

    expect(ruleNames(violations)).toEqual(['SCHEMA']);
  });

  it('RP-30: a non-object stop entry is SCHEMA', async () => {
    expect(ruleNames(await rules([null]))).toEqual(['SCHEMA']);
  });

  it('RP-31: passed is false exactly when a violation is reported', async () => {
    const ok = await checkPlanRules([stop()], request(), sources());
    const bad = await checkPlanRules(
      [stop({ place: 'p999' })],
      request(),
      sources(),
    );

    expect(ok).toMatchObject({ passed: true, violations: [] });
    expect(bad).toMatchObject({ passed: false });
  });
});

describe('plan rules: output shape and determinism', () => {
  it('RP-32: stop numbers are 1-based, and null for a whole-plan rule', async () => {
    const violations = await rules(
      [stop(), stop({ place: 'p999', start: '13:00', end: '14:00' })],
      { dates: [VALID_DATE, VALID_DATE_2] },
    );

    const notFound = violations.find(
      (entry) => entry.rule === 'PLACE_NOT_FOUND',
    );
    const emptyDay = violations.find((entry) => entry.rule === 'EMPTY_DAY');

    expect(notFound).toMatchObject({ stop: 2 });
    expect(emptyDay).toMatchObject({ stop: null });
  });

  it('RP-33: the same input always produces the same output', async () => {
    const input = [
      stop(),
      stop({ place: 'p999', start: '13:00', end: '14:00' }),
    ];
    const overrides = { dates: [VALID_DATE, VALID_DATE_2] };

    const first = await rules(input, overrides);
    const second = await rules(input, overrides);

    expect(second).toEqual(first);
  });

  it('RP-34: every violation carries the contract shape', async () => {
    const violations = await rules([stop({ place: 'p999' })]);

    expect(violations[0]).toHaveProperty('rule', 'PLACE_NOT_FOUND');
    expect(typeof violations[0]?.message).toBe('string');
    expect(Object.keys(violations[0] ?? {}).sort()).toEqual(
      ['message', 'rule', 'stop'].sort(),
    );
  });
});

/**
 * D-7 (M3-R4 audit): a structural problem aborts business-rule evaluation.
 *
 * The evaluator inspects the whole shape first, records `SCHEMA` and continues
 * collecting shape errors (`shapeOk = false`), then returns before any business
 * rule runs (`travel-eval/eval.mjs:417-435`):
 *
 *     const schema = (stop, message) => { shapeOk = false; add({ stop, rule: 'SCHEMA', message }); };
 *     ...
 *     if (!shapeOk) return null;
 *
 * Production ran the business rules anyway, so one input could return both
 * `SCHEMA` and `OVER_TOTAL` — a combination the evaluator can never emit.
 */
describe('plan rules: SCHEMA aborts business rules (D-7)', () => {
  it('RP-41: a foreign for alias returns SCHEMA alone, never with OVER_TOTAL', async () => {
    // One valid item spends 60,000 against a 1,000 VND group total (so
    // OVER_TOTAL would fire), and one item names a foreign member (SCHEMA).
    const violations = await rules(
      [
        stop({
          items: [
            { item: 'p001-m1', qty: 1, for: ['me'] },
            { item: 'p001-m1', qty: 1, for: ['not-a-member'] },
          ],
        }),
      ],
      { budget: { kind: 'group', groupTotalVnd: 1_000 } },
    );

    expect(ruleNames(violations)).toEqual(['SCHEMA']);
  });

  it('RP-42: a malformed stop does not also report CLOSED', async () => {
    const violations = await rules([
      { ...stop({ start: '18:00', end: '19:00' }), date: '14/12/2026' },
    ]);

    expect(ruleNames(violations)).toEqual(['SCHEMA']);
  });

  it('RP-43: a malformed item does not also report a missing item', async () => {
    const violations = await rules([
      { ...stop(), items: [{ item: 'p001-m1', qty: 0 }] },
    ]);

    expect(ruleNames(violations)).toEqual(['SCHEMA']);
  });

  it('RP-44: every schema problem is reported, and no rule runs alongside', async () => {
    // Two independent shape errors: a fractional qty and a foreign alias.
    const violations = await rules(
      [
        {
          ...stop(),
          items: [
            { item: 'p001-m1', qty: 1.5 },
            { item: 'p001-m1', for: ['ghost'] },
          ],
        },
      ],
      { budget: { kind: 'group', groupTotalVnd: 1_000 } },
    );

    expect(violations.length).toBeGreaterThanOrEqual(1);
    expect(ruleNames(violations)).toEqual(['SCHEMA']);
  });

  it('RP-45: a structurally valid plan still reports every business violation', async () => {
    // The abort is about shape only: a valid plan that breaks two business
    // rules must still report both.
    const violations = await rules([stop({ start: '18:00', end: '19:00' })], {
      budget: { kind: 'group', groupTotalVnd: 1_000 },
    });

    expect(ruleNames(violations)).toContain('CLOSED');
    expect(ruleNames(violations)).toContain('OVER_TOTAL');
  });

  it('RP-46: SCHEMA is reported before any place lookup is made', async () => {
    // A shape error must not cause a database read for a place.
    let lookups = 0;
    const outcome = await checkPlanRules(
      [{ ...stop(), items: [{ item: 'p001-m1', for: ['ghost'] }] }],
      request(),
      {
        ...sources(),
        findPlace: async () => {
          lookups += 1;
          return place('p001');
        },
      },
    );

    expect(ruleNames(outcome.violations)).toEqual(['SCHEMA']);
    expect(lookups).toBe(0);
  });
});

/**
 * R-7 (M3-R4 audit): weather `null` and missing coverage are different things.
 *
 * The evaluator accepts a `null` element inside a 24-value `rain` array
 * (`travel-eval/eval.mjs:259`: `v === null || (Number.isFinite(v) && 0..100)`),
 * but it refuses a *request* whose forecast window has no decidable rain value,
 * because the rain rule would otherwise be silently skipped
 * (`eval.mjs:308-315`):
 *
 *     if (!day) { err(`${where}: weather.json has no rain for ${d}, which is inside the forecast window`); continue; }
 *     for (let h = ...; h++) {
 *       if (day.rain[h] === null || day.rain[h] === undefined) { err(`${where}: weather.json has no rain for ${d} hour ${h}, ...`); break; }
 *     }
 *
 * So a `null` hour is *unknown*, not *dry*: it must never be read as 0% rain,
 * and it must not silently pass the window either.
 */
describe('plan rules: rain null and missing coverage (R-7)', () => {
  const outdoor = place('p001', { indoorOutdoor: 'outdoor' }, [
    menuItem('p001', 'p001-m1', 30_000, 'ticket'),
  ]);

  it('RP-47: a full 24-value numeric rain array is read hour by hour', async () => {
    const rain: Record<string, number | null> = {};
    for (let h = 0; h < 24; h += 1) {
      rain[`${VALID_DATE}|${h}`] = 10;
    }
    // One hour of the stop is wet.
    rain[`${VALID_DATE}|10`] = 80;

    const violations = await rules([stop()], {}, { places: [outdoor], rain });

    expect(ruleNames(violations)).toContain('RAIN');
  });

  it('RP-48: exactly 60 percent is allowed, above 60 is RAIN', async () => {
    const at60 = await rules(
      [stop()],
      {},
      { places: [outdoor], rain: { [`${VALID_DATE}|10`]: 60 } },
    );
    const at61 = await rules(
      [stop()],
      {},
      { places: [outdoor], rain: { [`${VALID_DATE}|10`]: 61 } },
    );

    expect(ruleNames(at60)).not.toContain('RAIN');
    expect(ruleNames(at61)).toContain('RAIN');
  });

  it('RP-49: a null hour is unknown, never a fabricated 0 percent or RAIN', async () => {
    const violations = await rules(
      [stop()],
      {},
      { places: [outdoor], rain: { [`${VALID_DATE}|10`]: null } },
    );

    // Not treated as 0% (which would be "dry"), and not treated as rain
    // either: the value simply is not known.
    expect(ruleNames(violations)).not.toContain('RAIN');
  });

  it('RP-50: an hour with no data at all is not read as 0 percent', async () => {
    // The source returns null for both "explicitly null" and "absent"; the
    // rule must distinguish neither of them from rain.
    const violations = await rules(
      [stop()],
      {},
      {
        places: [outdoor],
        rain: { [`${VALID_DATE}|10`]: null, [`${VALID_DATE}|11`]: 20 },
      },
    );

    expect(ruleNames(violations)).not.toContain('RAIN');
  });

  it('RP-51: the rain rule still only applies inside the forecast window', async () => {
    // A date outside asOf..asOf+6 is not evaluated for rain at all.
    const farDate = '2026-12-20'; // asOf + 6 on VALID_DATE = 2026-12-14
    const beyond = '2026-12-25';

    const inWindow = await rules(
      [stop({ date: farDate })],
      { dates: [farDate] },
      { places: [outdoor], rain: { [`${farDate}|10`]: 90 } },
    );
    const outsideWindow = await rules(
      [stop({ date: beyond })],
      { dates: [beyond] },
      { places: [outdoor], rain: { [`${beyond}|10`]: 90 } },
    );

    expect(ruleNames(inWindow)).toContain('RAIN');
    expect(ruleNames(outsideWindow)).not.toContain('RAIN');
  });

  it('RP-52: an indoor stop is never a rain violation, whatever the data says', async () => {
    const violations = await rules(
      [stop()],
      {},
      { places: [place('p001')], rain: { [`${VALID_DATE}|10`]: 100 } },
    );

    expect(ruleNames(violations)).not.toContain('RAIN');
  });
});
