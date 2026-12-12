import { parseClockTime, WEEKDAYS } from '../../places/domain/opening-hours.js';
import { isEligiblePlace } from '../../places/domain/place-eligibility.js';
import type { PlaceWithMenu } from '../../places/repositories/place.repository.js';
import { parseStops, type PlanStop } from './plan-stop.js';

/**
 * Deterministic plan rules for `validate_plan` (R-1 / R-8).
 *
 * This layer speaks the evaluator's rule vocabulary
 * (`travel-eval/eval.mjs`, `agent-tools-contract.md` §6), not the M2 Save
 * validator's. The semantics below mirror the evaluator exactly:
 *
 * - a stop must fit inside one opening period of its weekday; opening is
 *   inclusive and ending exactly at closing is allowed, with an overnight
 *   period (`26:00`) continuing into the next day;
 * - an outdoor stop touching an hour with rain above 60% inside the 7-day
 *   forecast window is `RAIN` (exactly 60% is allowed; missing data is not
 *   invented rain);
 * - travel time is checked per day from `startingPoint` at `hours.from`, a
 *   gap equal to the motorbike time is enough, and an unknown route fails;
 * - money is menu items only: `ticket_price_vnd` is display data and is
 *   never added on top of a ticket menu item (no double counting). Each
 *   member named in `for` pays the full `price * qty`; the group total is
 *   the sum of the per-member costs; the cap limit is the lowest non-null
 *   cap among members.
 *
 * Shape is checked first: a malformed stop list yields a single `SCHEMA`
 * violation and no business rule runs (the tool boundary keeps `SCHEMA` for
 * unparseable arguments; see `validate-plan.tool.ts`).
 */

export const PLAN_RULE_NAMES = [
  'PLACE_NOT_FOUND',
  'PLACE_NOT_CANDIDATE',
  'ITEM_NOT_FOUND',
  'NO_ITEM',
  'OUTSIDE_REQUEST',
  'CLOSED',
  'TRAVEL_TIME',
  'RAIN',
  'OVER_AMOUNT',
  'OVER_CAP',
  'OVER_TOTAL',
  'EMPTY_DAY',
  'SCHEMA',
] as const;

export type PlanRuleName = (typeof PLAN_RULE_NAMES)[number];

export interface PlanRuleViolation {
  readonly rule: PlanRuleName;
  readonly message: string;
  /** 1-based stop number as written in the plan, or null for a whole-plan rule. */
  readonly stop: number | null;
  /** Present only for member-scoped rules (NO_ITEM, OVER_CAP, OVER_AMOUNT). */
  readonly memberId?: string;
}

export interface PlanRuleMember {
  readonly alias: string;
  readonly userId: string;
  readonly capVnd: number | null;
}

/**
 * Resolves the `for` entries of a plan.
 *
 * The contract names members by alias, but the M2 schedule stores user ids,
 * and a model may echo either. Both are therefore accepted and canonicalised
 * to the member's alias, so spending is never double-counted under two names
 * and a violation always reports the alias the contract uses.
 */
function memberResolver(members: readonly PlanRuleMember[]) {
  const byKey = new Map<string, PlanRuleMember>();

  for (const member of members) {
    byKey.set(member.alias, member);
    byKey.set(member.userId, member);
  }

  return {
    resolve: (key: string): PlanRuleMember | null => byKey.get(key) ?? null,
  };
}

export type PlanRuleBudget =
  | { readonly kind: 'individual'; readonly amountVnd: number }
  | { readonly kind: 'group'; readonly groupTotalVnd: number };

export interface PlanRuleRequest {
  readonly asOf: string;
  readonly dates: readonly string[];
  readonly hours: { readonly from: string; readonly to: string };
  /**
   * Where the day starts. `null` means the request named no starting point,
   * so the trip before the first stop is not checked: an unknown start is
   * never assumed to be the first stop itself.
   */
  readonly startingPoint: string | null;
  readonly budget: PlanRuleBudget;
  readonly members: readonly PlanRuleMember[];
}

export interface PlanRuleSources {
  findPlace: (placeId: string) => Promise<PlaceWithMenu | null>;
  /** Motorbike minutes from `from` to `to`, or null when no route is known. */
  travelMinutes: (from: string, to: string) => Promise<number | null>;
  /** Rain chance (0-100) for a date/hour, or null when no data is known. */
  rainAt: (date: string, hour: number) => Promise<number | null>;
}

export interface PlanRuleOutcome {
  readonly passed: boolean;
  readonly violations: readonly PlanRuleViolation[];
}

/** Rain above this percentage fails an outdoor stop; exactly 60 is allowed. */
const RAIN_ABOVE_PERCENT = 60;
/** Forecast days, counting `asOf` as day 1 (last covered day is asOf + 6). */
const FORECAST_DAYS = 7;
const MINUTES_PER_DAY = 1440;

function dayNumber(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / 86_400_000;
}

/** ISO weekday, Monday = 0. */
function weekdayOf(date: string): number {
  return (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
}

function violation(
  rule: PlanRuleName,
  message: string,
  stop: number | null,
  memberId?: string,
): PlanRuleViolation {
  return memberId === undefined
    ? { rule, message, stop }
    : { rule, message, stop, memberId };
}

interface IndexedStop {
  readonly stop: PlanStop;
  /** 1-based number as written in the plan. */
  readonly n: number;
  readonly startMin: number;
  readonly endMin: number;
}

async function checkIndexedStop(
  entry: IndexedStop,
  request: PlanRuleRequest,
  sources: PlanRuleSources,
  add: (v: PlanRuleViolation) => void,
  spent: Map<string, number>,
): Promise<{ place: PlaceWithMenu | null; notCandidate: boolean }> {
  const { stop, n, startMin, endMin } = entry;
  const fromMin = parseClockTime(request.hours.from) ?? 0;
  const toMin = parseClockTime(request.hours.to) ?? MINUTES_PER_DAY;
  const members = memberResolver(request.members);
  const memberIds = request.members.map((m) => m.alias);

  // A request that named no dates cannot be "outside" itself: the date-membership
  // rule only applies when the request actually listed its dates.
  if (request.dates.length > 0 && !request.dates.includes(stop.date)) {
    add(
      violation(
        'OUTSIDE_REQUEST',
        `${stop.date} is not one of the requested dates ${request.dates.join(', ')}`,
        n,
      ),
    );
  } else if (startMin < fromMin || endMin > toMin) {
    add(
      violation(
        'OUTSIDE_REQUEST',
        `the requested hours are ${request.hours.from}-${request.hours.to}`,
        n,
      ),
    );
  }

  const place = await sources.findPlace(stop.place);
  if (!place) {
    add(
      violation(
        'PLACE_NOT_FOUND',
        `no place with id ${JSON.stringify(stop.place)}`,
        n,
      ),
    );
    return { place: null, notCandidate: false };
  }

  const notCandidate = !isEligiblePlace(place, place.menuItems);
  if (notCandidate) {
    add(
      violation(
        'PLACE_NOT_CANDIDATE',
        `place ${stop.place} is not a candidate`,
        n,
      ),
    );
  }

  if (place.openingHours) {
    const weekdayIdx = weekdayOf(stop.date);
    const weekday = WEEKDAYS[weekdayIdx]!;
    const periods: [number, number][] = place.openingHours[weekday].map((p) => [
      p.startMinute,
      Math.min(p.endMinute, MINUTES_PER_DAY),
    ]);
    const prevKey = WEEKDAYS[(weekdayIdx + 6) % 7]!;
    for (const p of place.openingHours[prevKey]) {
      if (p.endMinute > MINUTES_PER_DAY)
        periods.push([0, p.endMinute - MINUTES_PER_DAY]);
    }
    const fits = periods.some(([o, c]) => o <= startMin && endMin <= c);
    if (!fits)
      add(
        violation(
          'CLOSED',
          `place ${stop.place} does not fit inside one opening period on ${stop.date}`,
          n,
        ),
      );
  }

  if (place.indoorOutdoor === 'outdoor') {
    const offset = dayNumber(stop.date) - dayNumber(request.asOf);
    if (offset >= 0 && offset < FORECAST_DAYS) {
      const wet: string[] = [];
      for (let h = Math.floor(startMin / 60); h < Math.ceil(endMin / 60); h++) {
        const rain = await sources.rainAt(stop.date, h);
        if (rain !== null && rain > RAIN_ABOVE_PERCENT)
          wet.push(`${h}:00 ${rain}%`);
      }
      if (wet.length)
        add(
          violation(
            'RAIN',
            `outdoor stop with chance of rain above ${RAIN_ABOVE_PERCENT}%: ${wet.join(', ')}`,
            n,
          ),
        );
    }
  }

  const chose = new Set<string>();
  for (const item of stop.items) {
    // `for` omitted means every member of the request pays.
    const named = item.for === null ? memberIds : [...item.for];

    // A foreign name in `for` is a shape problem, and
    // `checkPlanRules` returns before this function runs when one exists
    // (eval.mjs:425, `shapeOk`). The skip is defensive only: silently
    // charging nobody would hide spending and make an over-budget plan read
    // as passing.
    const who: string[] = [];
    for (const key of named) {
      const member = members.resolve(key);

      if (member === null) {
        continue;
      }

      who.push(member.alias);
    }
    for (const alias of who) chose.add(alias);

    const found = place.menuItems.find((m) => m.itemId === item.item);
    if (!found) {
      add(
        violation(
          'ITEM_NOT_FOUND',
          `no menu item ${JSON.stringify(item.item)} at place ${stop.place}`,
          n,
        ),
      );
      continue;
    }
    for (const alias of who) {
      spent.set(alias, (spent.get(alias) ?? 0) + found.priceVnd * item.qty);
    }
  }
  // D-3 (M3-R4 audit): gate on the evaluator's own condition, not on the
  // dataset field.
  //
  // The evaluator's shared-data projection hardcodes the planning
  // representation's ticket price to zero and moves the real field to
  // `entryPrice` (`travel-eval/eval.mjs:180`):
  //
  //     ticketPrice: 0, entryPrice: p.ticket_price_vnd ?? null
  //
  // so its gate is only ever this (`eval.mjs:498`):
  //
  //     if (RULES.requireItemPerMember && !p.notCandidate && p.ticketPrice === 0)
  //
  // For every place in the shared dataset that holds, whatever
  // `ticket_price_vnd` says. Gating on `place.ticketPriceVnd === 0` therefore
  // limited the rule to the free places and hid a real evaluator violation at
  // every paid one. A paid entry ticket is also *not* a menu item: it never
  // shows that the member chose something.
  if (!notCandidate) {
    for (const id of memberIds) {
      if (!chose.has(id))
        add(
          violation(
            'NO_ITEM',
            `member ${id} chooses nothing at this place, so the plan shows no spending for them here`,
            n,
            id,
          ),
        );
    }
  }

  return { place, notCandidate };
}

/**
 * The structural problems of a parsed stop list (D-7).
 *
 * `parseStops` rejects a malformed *shape* (`qty`, `for`, dates, times, unknown
 * keys). Two shape problems survive parsing because they depend on the request:
 * a `for` entry that names a member this request does not have
 * (`eval.mjs:425`), and a null `for` on a request with no members at all.
 *
 * This runs over the whole list before any business rule so the layer returns
 * `SCHEMA` alone, exactly like the evaluator's `if (!shapeOk) return null`.
 */
function findShapeViolations(
  stops: readonly PlanStop[],
  request: PlanRuleRequest,
): PlanRuleViolation[] {
  const members = memberResolver(request.members);
  const found: PlanRuleViolation[] = [];

  stops.forEach((stop, index) => {
    for (const item of stop.items) {
      for (const key of item.for ?? []) {
        if (members.resolve(key) === null) {
          found.push(
            violation(
              'SCHEMA',
              `"for" names ${JSON.stringify(key)}, not a member of this request`,
              index + 1,
            ),
          );
        }
      }
    }
  });

  return found;
}

export async function checkPlanRules(
  rawStops: unknown,
  request: PlanRuleRequest,
  sources: PlanRuleSources,
): Promise<PlanRuleOutcome> {
  const parsed = parseStops(rawStops);
  if (!parsed.ok) {
    return {
      passed: false,
      violations: [violation('SCHEMA', parsed.message, null)],
    };
  }
  const stops = parsed.value;

  // D-7 (M3-R4 audit): the whole shape is checked before any business rule.
  //
  // The evaluator collects every structural problem, then returns before the
  // business rules run (`travel-eval/eval.mjs:418-435`):
  //
  //     const schema = (stop, message) => { shapeOk = false; add({ stop, rule: 'SCHEMA', message }); };
  //     ...
  //     if (!shapeOk) return null;
  //
  // Running the rules anyway produced combinations the evaluator can never
  // emit, such as `SCHEMA` plus `OVER_TOTAL` for an input it rejects outright.
  const shapeViolations = findShapeViolations(stops, request);

  if (shapeViolations.length > 0) {
    return { passed: false, violations: shapeViolations };
  }

  const violations: PlanRuleViolation[] = [];
  const add = (v: PlanRuleViolation) => violations.push(v);

  const indexed: IndexedStop[] = stops.map((stop, i) => ({
    stop,
    n: i + 1,
    startMin: parseClockTime(stop.start) ?? 0,
    endMin: parseClockTime(stop.end) ?? MINUTES_PER_DAY,
  }));

  const sorted = [...indexed].sort(
    (a, b) =>
      dayNumber(a.stop.date) - dayNumber(b.stop.date) ||
      a.startMin - b.startMin ||
      a.n - b.n,
  );

  const spent = new Map(request.members.map((m) => [m.alias, 0]));
  const existsByN = new Map<number, boolean>();

  for (const entry of sorted) {
    const { place } = await checkIndexedStop(
      entry,
      request,
      sources,
      add,
      spent,
    );
    existsByN.set(entry.n, place !== null);
  }

  const fromMin = parseClockTime(request.hours.from) ?? 0;
  for (const date of new Set(sorted.map((e) => e.stop.date))) {
    let prevNode: string | null = request.startingPoint;
    let prevEnd = fromMin;
    for (const entry of sorted.filter((e) => e.stop.date === date)) {
      if (!existsByN.get(entry.n)) {
        // An unknown place cannot lend a travel time to the next stop.
        prevNode = null;
        continue;
      }

      if (prevNode !== null) {
        const need = await sources.travelMinutes(prevNode, entry.stop.place);
        const gap = entry.startMin - prevEnd;

        if (need === null) {
          add(violation('TRAVEL_TIME', `no known travel time`, entry.n));
        } else if (gap < 0) {
          add(
            violation(
              'TRAVEL_TIME',
              `starts before the previous stop ends`,
              entry.n,
            ),
          );
        } else if (need > gap) {
          add(
            violation(
              'TRAVEL_TIME',
              `${need} min needed, gap is ${gap} min`,
              entry.n,
            ),
          );
        }
      }

      prevNode = entry.stop.place;
      prevEnd = entry.endMin;
    }
  }

  for (const d of request.dates) {
    const count = indexed.filter((e) => e.stop.date === d).length;
    if (count < 1) add(violation('EMPTY_DAY', `no stop on ${d}`, null));
  }

  if (request.budget.kind === 'individual') {
    for (const m of request.members) {
      const got = spent.get(m.alias) ?? 0;
      if (got > request.budget.amountVnd) {
        add(
          violation(
            'OVER_AMOUNT',
            `member ${m.alias} spends ${got} VND, over the individual amount ${request.budget.amountVnd} VND`,
            null,
            m.alias,
          ),
        );
      }
    }
  } else {
    const caps = request.members
      .map((m) => m.capVnd)
      .filter((c): c is number => c !== null);
    if (caps.length) {
      const lowest = Math.min(...caps);
      for (const m of request.members) {
        const got = spent.get(m.alias) ?? 0;
        if (got > lowest)
          add(
            violation(
              'OVER_CAP',
              `member ${m.alias} spends ${got} VND, over the lowest cap ${lowest} VND`,
              null,
              m.alias,
            ),
          );
      }
    }
    const sum = [...spent.values()].reduce((a, b) => a + b, 0);
    if (sum > request.budget.groupTotalVnd) {
      add(
        violation(
          'OVER_TOTAL',
          `the group spends ${sum} VND, over the group total ${request.budget.groupTotalVnd} VND`,
          null,
        ),
      );
    }
  }

  return { passed: violations.length === 0, violations };
}
