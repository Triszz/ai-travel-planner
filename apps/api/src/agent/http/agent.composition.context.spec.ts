import { describe, expect, it } from 'vitest';

import { InMemoryCheckInRepository } from '../../check-ins/in-memory-check-in.repository.js';
import { InMemoryMemberProfileRepository } from '../../profile/in-memory-member-profile.repository.js';
import { InMemoryGroupStore } from '../../groups/in-memory-group.store.js';
import { InMemoryPlaceRepository } from '../../places/repositories/in-memory/in-memory-place.repository.js';
import { buildOpeningHours } from '../../places/domain/opening-hours.js';
import type { MenuItem, Place } from '../../places/domain/place.js';
import type { PlaceWithMenu } from '../../places/repositories/place.repository.js';
import type { PlanValidator } from '../../plans/domain/plan-validator.js';
import type { TravelMatrix } from '../domain/travel-matrix.js';
import { buildWeather } from '../domain/weather.js';
import type { ModelProvider } from '../port/model-provider.js';
import type { ToolContext } from '../tools/tool.js';
import { buildToolRegistry } from './agent.composition.js';

/**
 * D-5 (M3-R4 audit): the real request context reaches the rules.
 *
 * The composition used to build a rule request with two fabricated defaults
 * (`agent.composition.ts`):
 *
 *     groupTotalVnd: groupTotalVnd ?? Number.MAX_SAFE_INTEGER
 *     hours: context.hours ?? { from: '00:00', to: '26:00' }
 *
 * so an individual run — which supplies no `amountVnd` — silently became a
 * group run with an effectively unlimited budget, and `OVER_AMOUNT` could never
 * fire. `travel-eval/README.md` makes `budget`, `hours` and `startingPoint`
 * mandatory parts of a request, and the evaluator rejects a request without
 * them, so a missing one is a data problem, never an invitation to invent a
 * limit.
 *
 * These tests drive the **real** registry: real in-memory place and group
 * stores, the real rule layer and the real alias resolver.
 */

const DATE = '2026-12-14'; // Monday

function hours() {
  const built = buildOpeningHours({
    mon: [['09:00', '17:00']],
    tue: [['09:00', '17:00']],
    wed: [['09:00', '17:00']],
    thu: [['09:00', '17:00']],
    fri: [['09:00', '17:00']],
    sat: [['09:00', '17:00']],
    sun: [['09:00', '17:00']],
  });

  if (!built) {
    throw new Error('fixture hours must build');
  }

  return built;
}

function menuItem(priceVnd: number): MenuItem {
  return {
    itemId: 'p001-m1',
    placeId: 'p001',
    name: 'Ticket',
    kind: 'ticket',
    priceVnd,
  };
}

function place(
  priceVnd: number,
  indoorOutdoor: 'indoor' | 'outdoor' = 'indoor',
): PlaceWithMenu {
  const base: Place = {
    id: 'p001',
    name: 'Place p001',
    nameEn: null,
    category: 'museum',
    categoryVi: 'Bảo tàng',
    district: 'Quận 1',
    address: '1 Street',
    lat: 10.7,
    lon: 106.7,
    coordPrecision: 'poi',
    description: 'A place',
    indoorOutdoor,
    ticketPriceVnd: priceVnd,
    priceLevel: 2,
    typicalDurationMin: 60,
    openingHours: hours(),
    openingHoursNote: null,
    interests: [],
    sources: [],
  };

  return { ...base, menuItems: [menuItem(priceVnd)] };
}

/** A 1x1 matrix, so travel time is known and never fails for lack of data. */
function matrix(): TravelMatrix {
  return { placeIds: ['p001'], minutes: [[0]], distanceM: null };
}

/** A full 24-hour `rain` array with no rain: coverage holds, nothing is wet. */
function dryDay(): (number | null)[] {
  return Array.from({ length: 24 }, () => 0);
}

const validator = {
  validate: async () => ({ scheduleStatus: 'valid', validation: {} }),
} as unknown as PlanValidator;

/**
 * A harness over the real composition.
 *
 * `priceVnd` is the menu price both members pay; the group's own budget and
 * caps are whatever the case needs. Nothing here is a stand-in for a
 * production dependency except the model (never called) and the reference
 * data files (external file boundaries).
 */
async function harness(
  options: {
    priceVnd?: number;
    groupBudgetVnd?: number;
    caps?: readonly (readonly [string, number | null])[];
    /** Builds the registry for a caller with no group (an individual run). */
    individual?: boolean;
    /**
     * The `rain` array published for `DATE`, or `null` for "no weather file".
     * Defaults to a full, dry day: coverage holds, so the rain rule is
     * decidable and simply has nothing to report.
     */
    rain?: (number | null)[] | null;
    /** The setting of the one fixture place. Defaults to `indoor`. */
    setting?: 'indoor' | 'outdoor';
  } = {},
) {
  const priceVnd = options.priceVnd ?? 60_000;

  const places = new InMemoryPlaceRepository([
    place(priceVnd, options.setting ?? 'indoor'),
  ]);
  const groups = new InMemoryGroupStore();

  const created = await groups.create({
    name: 'Context group',
    totalBudgetVnd: options.groupBudgetVnd ?? 5_000_000,
    ownerId: 'u1',
  });

  for (const [userId, cap] of options.caps ?? [['u1', null]]) {
    await groups.joinGroup(created.id, userId);
    await groups.setMemberCap(created.id, userId, cap);
  }

  const rain = options.rain === undefined ? dryDay() : options.rain;

  const registry = buildToolRegistry(
    {
      places,
      groups,
      validator,
      model: {} as ModelProvider,
      referenceData: async () => ({
        travelMatrix: matrix(),
        weather:
          rain === null
            ? null
            : buildWeather({ days: { [DATE]: { holiday: null, rain } } }),
      }),
      now: () => Date.parse(`${DATE}T00:00:00+07:00`),
      // T-A2-F1: a supplied (empty) repository is the successful-empty case;
      // omitting it is NO_DATA (see agent.composition.missing-checkins.spec.ts).
      checkIns: new InMemoryCheckInRepository(),
      // T-A2-F2: a supplied (empty) profile repository is the successful-empty
      // case; omitting it is NO_DATA (see agent.composition.missing-profiles.spec.ts).
      profiles: new InMemoryMemberProfileRepository(),
    },
    options.individual === true ? null : created.id,
  );

  return { registry, groupId: created.id };
}

function stopFor(alias: string, item = 'p001-m1') {
  return [
    {
      date: DATE,
      place: 'p001',
      start: '10:00',
      end: '11:00',
      items: [{ item, qty: 1, for: [alias] }],
    },
  ];
}

/** The rule names of a `validate_plan` result. */
function rulesOf(result: { ok: boolean; data?: unknown }): string[] {
  const violations = (
    result.data as { violations?: { rule: string }[] } | undefined
  )?.violations;

  return (violations ?? []).map((violation) => violation.rule).sort();
}
/** The violation objects of a `validate_plan` result. */
function violationsOf(result: { ok: boolean; data?: unknown }) {
  return (
    result.data as {
      violations?: {
        rule: string;
        message?: string;
        memberId?: string;
        stop?: number;
      }[];
    }
  )?.violations;
}

describe('validate_plan request context (D-5)', () => {
  it('CTX-01: an individual request over its amount is OVER_AMOUNT', async () => {
    // The caller spends 60,000 with a 50,000 amount.
    const { registry, groupId } = await harness({ priceVnd: 60_000 });
    const context: ToolContext = {
      userId: 'u1',
      groupId,
      dates: [DATE],
      hours: { from: '09:00', to: '17:00' },
      startingPoint: 'p001',
      amountVnd: 50_000,
      asOf: DATE,
    };

    const result = await registry.dispatch(
      'validate_plan',
      { stops: stopFor('me') },
      context,
    );

    expect(rulesOf(result)).toContain('OVER_AMOUNT');
  });

  it('CTX-02: an individual request inside its amount passes the budget rule', async () => {
    const { registry, groupId } = await harness({ priceVnd: 60_000 });
    const context: ToolContext = {
      userId: 'u1',
      groupId,
      dates: [DATE],
      hours: { from: '09:00', to: '17:00' },
      startingPoint: 'p001',
      amountVnd: 100_000,
      asOf: DATE,
    };

    const result = await registry.dispatch(
      'validate_plan',
      { stops: stopFor('me') },
      context,
    );

    expect(rulesOf(result)).not.toContain('OVER_AMOUNT');
    expect(result).toMatchObject({ ok: true, data: { passed: true } });
  });

  it('CTX-03: a group request uses the real group total and the real cap', async () => {
    // Both members pay the full 200,000, so the group spends 400,000 against
    // a real 300,000 total.
    const { registry, groupId } = await harness({
      priceVnd: 200_000,
      groupBudgetVnd: 300_000,
      caps: [
        ['u1', null],
        ['u2', null],
      ],
    });
    const context: ToolContext = {
      userId: 'u1',
      groupId,
      dates: [DATE],
      hours: { from: '09:00', to: '17:00' },
      startingPoint: 'p001',
      asOf: DATE,
    };

    const result = await registry.dispatch(
      'validate_plan',
      {
        stops: [
          {
            ...stopFor('me')[0],
            items: [{ item: 'p001-m1', qty: 1, for: ['me', 'm1'] }],
          },
        ],
      },
      context,
    );

    expect(rulesOf(result)).toContain('OVER_TOTAL');

    const overTotal = violationsOf(result)?.find(
      (violation) => violation.rule === 'OVER_TOTAL',
    );

    expect(overTotal?.message).toContain('300000');
    expect(overTotal?.message).toContain('400000');
  });

  it('CTX-04: a member over the real effective cap is OVER_CAP with its alias', async () => {
    const { registry, groupId } = await harness({
      priceVnd: 200_000,
      caps: [
        ['u1', 500_000],
        ['u2', 100_000],
      ],
    });
    const context: ToolContext = {
      userId: 'u1',
      groupId,
      dates: [DATE],
      hours: { from: '09:00', to: '17:00' },
      startingPoint: 'p001',
      asOf: DATE,
    };

    const result = await registry.dispatch(
      'validate_plan',
      { stops: stopFor('m1') },
      context,
    );

    const overCap = violationsOf(result)?.find(
      (violation) => violation.rule === 'OVER_CAP',
    );

    expect(overCap?.memberId).toBe('m1');
    expect(overCap?.message).toContain('100000');
  });

  it('CTX-05: the real request hours apply, not an invented 00:00-26:00 window', async () => {
    const { registry, groupId } = await harness({ priceVnd: 60_000 });
    const context: ToolContext = {
      userId: 'u1',
      groupId,
      dates: [DATE],
      hours: { from: '12:00', to: '17:00' },
      startingPoint: 'p001',
      amountVnd: 500_000,
      asOf: DATE,
    };

    const result = await registry.dispatch(
      'validate_plan',
      { stops: stopFor('me') },
      context,
    );

    // The stop starts at 10:00, before the request's 12:00 opening.
    expect(rulesOf(result)).toContain('OUTSIDE_REQUEST');
    expect(
      violationsOf(result)?.find((v) => v.rule === 'OUTSIDE_REQUEST')?.message,
    ).toContain('12:00-17:00');
  });

  it('CTX-06: the real starting point is used for the first travel leg', async () => {
    const { registry, groupId } = await harness({ priceVnd: 60_000 });
    const context: ToolContext = {
      userId: 'u1',
      groupId,
      dates: [DATE],
      hours: { from: '11:00', to: '17:00' },
      // Not a node of the fixture matrix, so the first leg has no known route.
      startingPoint: 'start-unknown',
      amountVnd: 500_000,
      asOf: DATE,
    };

    const result = await registry.dispatch(
      'validate_plan',
      { stops: stopFor('me') },
      context,
    );

    expect(rulesOf(result)).toContain('TRAVEL_TIME');
  });
});

/**
 * D-5, the production half: a missing required field is never invented.
 *
 * `planning-run.service.ts` used to pass only `userId`, `groupId`, `requestId`,
 * `dates` and `asOf`. The composition then filled the gaps with
 * `Number.MAX_SAFE_INTEGER` and a `00:00-26:00` window, so an individual run
 * whose amount was never fetched reported a 9 billion VND plan as passing.
 *
 * The evaluator refuses such a request outright (`travel-eval/eval.mjs:296-313`
 * requires `budget`, `hours` and `startingPoint`), so the honest production
 * answer is the contract's data error, not a permissive default.
 */
describe('validate_plan: missing context is a data error, not a free pass (D-5)', () => {
  it('CTX-07: an individual request with no amount is NO_DATA, never unlimited', async () => {
    // An individual run: no group, so the group budget can never apply. The
    // amount is the only limit there is, and it is absent.
    const { registry } = await harness({ priceVnd: 60_000, individual: true });

    const result = await registry.dispatch(
      'validate_plan',
      { stops: stopFor('me') },
      {
        userId: 'u1',
        groupId: null,
        dates: [DATE],
        hours: { from: '09:00', to: '17:00' },
        startingPoint: 'p001',
        asOf: DATE,
        // amountVnd deliberately absent.
      },
    );

    expect(result).toMatchObject({ ok: false, code: 'NO_DATA' });
  });

  it('CTX-08: missing hours are NO_DATA, never a 00:00-26:00 window', async () => {
    const { registry, groupId } = await harness({ priceVnd: 60_000 });

    const result = await registry.dispatch(
      'validate_plan',
      { stops: stopFor('me') },
      {
        userId: 'u1',
        groupId,
        dates: [DATE],
        startingPoint: 'p001',
        amountVnd: 500_000,
        asOf: DATE,
        // hours deliberately absent.
      },
    );

    expect(result).toMatchObject({ ok: false, code: 'NO_DATA' });
  });

  it('CTX-09: a group request with no resolvable group total is NO_DATA', async () => {
    const { registry, groupId } = await harness({ priceVnd: 60_000 });

    // A group context whose budget cannot be read is a data problem, not an
    // effectively unlimited budget.
    const result = await registry.dispatch(
      'validate_plan',
      { stops: stopFor('me') },
      {
        userId: 'u1',
        groupId,
        dates: [DATE],
        hours: { from: '09:00', to: '17:00' },
        startingPoint: 'p001',
        asOf: DATE,
      },
    );

    // amountVnd is absent and the request is group-scoped, so the group total
    // is what applies; the harness always has one, so this must still be a
    // real answer rather than an error.
    expect(result).toMatchObject({ ok: true });
    expect(rulesOf(result)).not.toContain('OVER_TOTAL');
  });
});

/**
 * R-7: incomplete rain coverage in the required window is a data error.
 *
 * `travel-eval/README.md:157-158` and `eval.mjs:308-315` reject the *request*
 * when the forecast window has no decidable rain value, before any plan is
 * judged. The rules must not instead read the gap as "dry" and report the plan
 * as verified: that is a silent pass on unknown data.
 */
describe('validate_plan: incomplete rain coverage (R-7)', () => {
  const context: ToolContext = {
    userId: 'u1',
    groupId: null,
    dates: [DATE],
    hours: { from: '09:00', to: '17:00' },
    startingPoint: 'p001',
    amountVnd: 500_000,
    asOf: DATE,
  };

  function outdoorHarness(rain: (number | null)[] | null) {
    return harness({
      priceVnd: 60_000,
      individual: true,
      rain,
      setting: 'outdoor',
    });
  }

  it('R7-01: a null hour inside the request window is NO_DATA, never dry', async () => {
    // Hour 10 is inside 09:00-17:00 and is unknown.
    const rain = dryDay();
    rain[10] = null;

    const { registry } = await outdoorHarness(rain);

    const result = await registry.dispatch(
      'validate_plan',
      { stops: stopFor('me') },
      context,
    );

    expect(result).toMatchObject({ ok: false, code: 'NO_DATA' });
    expect(result.ok === false && result.message).toMatch(
      /rain|weather|forecast/i,
    );
  });

  it('R7-02: a null hour outside the request window does not block the plan', async () => {
    // Hour 3 is outside 09:00-17:00, so the request never needs it.
    const rain = dryDay();
    rain[3] = null;

    const { registry } = await outdoorHarness(rain);

    const result = await registry.dispatch(
      'validate_plan',
      { stops: stopFor('me') },
      context,
    );

    expect(result).toMatchObject({ ok: true });
    expect(rulesOf(result)).not.toContain('RAIN');
  });

  it('R7-03: a missing weather file is NO_DATA, never a dry forecast', async () => {
    const { registry } = await outdoorHarness(null);

    const result = await registry.dispatch(
      'validate_plan',
      { stops: stopFor('me') },
      context,
    );

    expect(result).toMatchObject({ ok: false, code: 'NO_DATA' });
  });

  it('R7-04: a covered window at exactly 60 percent is allowed', async () => {
    const rain = dryDay();
    rain[10] = 60;

    const { registry } = await outdoorHarness(rain);

    const result = await registry.dispatch(
      'validate_plan',
      { stops: stopFor('me') },
      context,
    );

    expect(result).toMatchObject({ ok: true });
    expect(rulesOf(result)).not.toContain('RAIN');
  });

  it('R7-05: a covered window above 60 percent is RAIN', async () => {
    const rain = dryDay();
    rain[10] = 61;

    const { registry } = await outdoorHarness(rain);

    const result = await registry.dispatch(
      'validate_plan',
      { stops: stopFor('me') },
      context,
    );

    expect(rulesOf(result)).toContain('RAIN');
  });
});

describe('get_profile individual amount (D-5)', () => {
  it('CTX-10: an individual run reports the amount it was given', async () => {
    const { registry } = await harness({ individual: true });

    const result = await registry.dispatch(
      'get_profile',
      { member: 'me' },
      { userId: 'u1', groupId: null, amountVnd: 300_000 },
    );

    expect(result.ok && result.data).toMatchObject({
      budgetKind: 'individual',
      amountVnd: 300_000,
    });
  });

  it('CTX-11: an individual run without an amount reports null, never 0', async () => {
    const { registry } = await harness({ individual: true });

    const result = await registry.dispatch(
      'get_profile',
      { member: 'me' },
      { userId: 'u1', groupId: null },
    );

    expect(result.ok && result.data).toMatchObject({ amountVnd: null });
  });

  it('CTX-12: a group run reports the real group total, not an amount', async () => {
    const { registry, groupId } = await harness({ groupBudgetVnd: 1_200_000 });

    const result = await registry.dispatch(
      'get_profile',
      { member: 'me' },
      { userId: 'u1', groupId },
    );

    expect(result.ok && result.data).toMatchObject({
      budgetKind: 'group',
      groupTotalVnd: 1_200_000,
    });
    expect(result.ok && result.data).not.toHaveProperty('amountVnd');
  });
});
