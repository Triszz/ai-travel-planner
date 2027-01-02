import {
  MINUTES_PER_DAY,
  parseClockTime,
  WEEKDAYS,
} from '../../places/domain/opening-hours.js';
import { isEligiblePlace } from '../../places/domain/place-eligibility.js';
import type { PlaceWithMenu } from '../../places/repositories/place.repository.js';
import type { Schedule, ScheduleStop } from './schedule.js';
import type { PlanRuleSources } from './plan-validator.js';
import type { ValidationViolation } from './validation-result.js';

/**
 * The five backend validation rules of M6 (V1-V5).
 *
 * The semantics are the evaluator's (`travel-eval/eval.mjs`), because the
 * brief and `travel-eval/README.md` delegate the rule interpretation to it:
 *
 * - V1 existence: a stop's place must exist in the shared dataset and every
 *   selected item must be one of that place's menu items.
 * - V2 opening hours: a stop must fit inside **one** opening period of its
 *   weekday. Opening is inclusive and ending exactly at closing is allowed
 *   (`stopMayEndAtClosing`, `eval.mjs:28`). A period may cross midnight
 *   (`22:00`-`26:00`), and the morning part belongs to the next weekday. A
 *   midday break is simply a gap between two periods, so a stop spanning it
 *   fits neither. A place with no usable opening hours is never assumed open:
 *   the evaluator marks it `notCandidate` (`eval.mjs:265-268`) and reports
 *   `PLACE_NOT_CANDIDATE` (`eval.mjs:466`).
 * - V3 travel time: consecutive stops of one day are checked with the
 *   directed motorbike matrix. A gap equal to the travel time is enough; an
 *   unknown route is a violation, never 0. The leg from the day's starting
 *   point to the first stop is checked **only when a starting point is
 *   supplied** (`trip.startingPoint`): the evaluator checks it from
 *   `req.startingPoint` at the requested hours start (`eval.mjs:504-516`), but
 *   a saved plan revision stores stops only, so Save has no starting point to
 *   check against and does not claim to have checked it.
 * - V4 spending: delegated to `calculateBudget` (the M2 calculator already
 *   mirrors `eval.mjs`), never to a model or frontend total.
 * - V5 rain: an outdoor stop touching an hour whose rain chance is above 60%
 *   fails. Exactly 60% passes. Missing forecast data inside the forecast
 *   window fails safely; outside it the rule does not apply, exactly like
 *   `inForecast` (`eval.mjs:324-327`, `:478`).
 *
 * Stop times are read from the ISO `startAt`/`endAt` datetimes in **Vietnam
 * local time** (UTC+7), the same zone the dataset's opening hours use.
 */

/** Rain above this percentage fails an outdoor stop; exactly 60 is allowed. */
export const RAIN_ABOVE_PERCENT = 60;

/** Forecast days, counting `asOf` as day 1 (the last covered day is +6). */
export const FORECAST_DAYS = 7;

/** Minutes offset of Vietnam local time (UTC+7, no daylight saving). */
const VN_OFFSET_MINUTES = 7 * 60;

const MS_PER_DAY = 86_400_000;

/**
 * The trip-level context of a validation.
 *
 * The evaluator checks the first leg of each day from the requested starting
 * point at the requested hours start (`eval.mjs:504-516`). A saved plan
 * revision carries stops only, so Save passes no trip context and the first
 * leg is not checked there; `validate_plan` has the request context and does
 * pass it.
 */
export interface TripContext {
  /** The place id the day starts from. */
  readonly startingPoint: string;
  /** The requested hours start, in minutes from midnight, inclusive. */
  readonly fromMinute: number;
  /**
   * The requested hours end, in minutes from midnight, inclusive as a stop
   * end (`eval.mjs:458`: a stop ending exactly at `hours.to` is inside).
   * Absent means the caller has no requested window to judge against, so
   * no `OUTSIDE_REQUEST` violation is claimed.
   */
  readonly toMinute?: number;
  /**
   * The requested trip date. Absent means the caller has no requested date to
   * judge against.
   */
  readonly date?: string;
}

function dayNumber(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / MS_PER_DAY;
}

function isRealDate(date: string): boolean {
  const ms = Date.parse(`${date}T00:00:00Z`);

  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === date;
}

/** `asOf` is day 1, so `asOf + 6` is the last covered day (`eval.mjs:324-327`). */
function inForecast(asOf: string, date: string): boolean {
  const offset = dayNumber(date) - dayNumber(asOf);

  return offset >= 0 && offset < FORECAST_DAYS;
}

/** The Vietnam local calendar date `days` after `date`. */
function addDays(date: string, days: number): string {
  return new Date(dayNumber(date) * MS_PER_DAY + days * MS_PER_DAY)
    .toISOString()
    .slice(0, 10);
}

/** ISO weekday, Monday = 0. */
function weekdayOf(date: string): number {
  return (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
}

/**
 * The local Vietnam minutes-of-day of an ISO datetime.
 *
 * The dataset's hours are local time, so a UTC instant is shifted by +07:00
 * before it is compared. Reading the wall clock out of the string instead
 * would silently accept an offset the plan never promised.
 */
export function vietnamMinuteOfDay(iso: string): number | null {
  const epoch = Date.parse(iso);

  if (Number.isNaN(epoch)) {
    return null;
  }

  const shifted = epoch + VN_OFFSET_MINUTES * 60_000;

  return Math.floor((shifted % MS_PER_DAY) / 60_000);
}

/** The local Vietnam calendar date of an ISO datetime. */
export function vietnamDateOf(iso: string): string | null {
  const epoch = Date.parse(iso);

  if (Number.isNaN(epoch)) {
    return null;
  }

  return new Date(epoch + VN_OFFSET_MINUTES * 60_000)
    .toISOString()
    .slice(0, 10);
}

/** An opening period as absolute minutes from the start of the stop's day. */
interface Interval {
  /** Inclusive opening instant. May be negative for a period of yesterday. */
  readonly open: number;
  /** Exclusive closing instant. May exceed 1440 for an overnight period. */
  readonly close: number;
}

/**
 * The opening intervals that apply to a weekday, in the same coordinate
 * system as the stop: minutes from midnight of that weekday.
 *
 * - The weekday's own periods keep their full range, so an overnight period
 *   `[22:00, 26:00]` still covers a stop that ends after midnight.
 * - A period of the **previous** weekday that runs past midnight is shifted
 *   back by one day, so `[22:00, 26:00]` of Sunday becomes `[-120, 120]` on
 *   Monday and covers a Monday 00:30 stop.
 *
 * Nothing is clipped to 1440: clipping is what silently rejected a valid
 * `23:00`-`00:30` stop inside a `22:00`-`26:00` period.
 */
function intervalsOf(place: PlaceWithMenu, weekday: number): Interval[] {
  if (!place.openingHours) {
    return [];
  }

  const intervals: Interval[] = [];

  for (const period of place.openingHours[WEEKDAYS[weekday]!]) {
    intervals.push({ open: period.startMinute, close: period.endMinute });
  }

  const previousKey = WEEKDAYS[(weekday + 6) % 7]!;

  for (const period of place.openingHours[previousKey]) {
    if (period.endMinute > MINUTES_PER_DAY) {
      intervals.push({
        open: period.startMinute - MINUTES_PER_DAY,
        close: period.endMinute - MINUTES_PER_DAY,
      });
    }
  }

  return intervals;
}

interface IndexedStop {
  readonly stop: ScheduleStop;
  /** The path used in a violation, e.g. `days[0].stops[1]`. */
  readonly path: string;
  /** The day the schedule groups the stop under. */
  readonly date: string;
  /** The Vietnam local date the stop actually starts on. */
  readonly startDate: string;
  readonly startMin: number;
  /** May exceed 1440 when the stop crosses midnight. */
  readonly endMin: number;
}

/**
 * Runs V1, V2, V3 and V5 over a parsed schedule.
 *
 * V4 (spending) is not here: it is the M2 budget calculator, which Save
 * already runs. `asOf` anchors the 7-day forecast window, and `trip` supplies
 * the starting point when the caller has one.
 */
export async function checkScheduleRules(
  schedule: Schedule,
  sources: PlanRuleSources,
  asOf: string,
  trip?: TripContext,
): Promise<ValidationViolation[]> {
  const violations: ValidationViolation[] = [];

  if (!isRealDate(asOf)) {
    // Without a usable anchor the rain rule cannot speak about any date, and
    // silently skipping it would turn unknown into dry.
    violations.push({
      code: 'WEATHER_DATA_MISSING',
      path: 'days',
      message: `The forecast anchor ${JSON.stringify(asOf)} is not a real date, so no outdoor stop can be checked.`,
    });
  }

  const indexed: IndexedStop[] = [];

  schedule.days.forEach((day, dayIndex) => {
    day.stops.forEach((stop, stopIndex) => {
      const startMin = vietnamMinuteOfDay(stop.startAt);
      const endMin = vietnamMinuteOfDay(stop.endAt);
      const startDate = vietnamDateOf(stop.startAt) ?? day.date;
      const duration = Math.round(
        (Date.parse(stop.endAt) - Date.parse(stop.startAt)) / 60_000,
      );

      if (
        startMin === null ||
        endMin === null ||
        !Number.isFinite(duration) ||
        duration <= 0
      ) {
        violations.push({
          code: 'SCHEDULE_INVALID',
          path: `days[${dayIndex}].stops[${stopIndex}].startAt`,
          message: 'The stop has no readable start or end time.',
        });
        return;
      }

      // Travel is checked per listed day, so a stop listed under another day
      // would escape the check against the stops it really follows.
      if (startDate !== day.date) {
        violations.push({
          code: 'SCHEDULE_INVALID',
          path: `days[${dayIndex}].stops[${stopIndex}].startAt`,
          message: `The stop starts on ${startDate} but is listed under ${day.date}.`,
        });
        return;
      }

      // Measured from the day the stop starts on: a stop that crosses
      // midnight ends past 1440 instead of wrapping to a small number.
      indexed.push({
        stop,
        path: `days[${dayIndex}].stops[${stopIndex}]`,
        date: day.date,
        startDate,
        startMin,
        endMin: startMin + duration,
      });
    });
  });

  // V1, V2, V5 per stop.
  const placeByPath = new Map<string, PlaceWithMenu | null>();

  for (const entry of indexed) {
    // V1 - the place must be trusted data.
    const place = await sources.findPlace(entry.stop.placeId);

    placeByPath.set(entry.path, place);

    // Requested date, then requested window (`eval.mjs:456-458`): a stop on
    // another date is reported once, not for its hours as well. Each is judged
    // only when the caller supplied it (the persisted trip context). Ending
    // exactly at `hoursTo` is inside; an overnight end past 1440 is outside a
    // same-day window. Independent of the place checks below.
    if (trip?.date !== undefined && entry.startDate !== trip.date) {
      violations.push({
        code: 'OUTSIDE_REQUEST',
        path: entry.path,
        message: `The stop is on ${entry.startDate}, the trip is on ${trip.date}.`,
      });
    } else if (
      trip?.toMinute !== undefined &&
      (entry.startMin < trip.fromMinute || entry.endMin > trip.toMinute)
    ) {
      violations.push({
        code: 'OUTSIDE_REQUEST',
        path: entry.path,
        message: `The stop lies outside the requested hours window on ${entry.startDate}.`,
      });
    }

    if (!place) {
      violations.push({
        code: 'PLACE_NOT_FOUND',
        path: entry.path,
        message: `No place with id ${JSON.stringify(entry.stop.placeId)} exists in the shared dataset.`,
      });
    } else {
      // V1/V2 - candidate eligibility, the same predicate the Agent rule
      // layer and `search_places` use (`isEligiblePlace`): valid opening
      // hours, a valid ticket price and at least one valid menu item.
      // The evaluator reports the same condition as `PLACE_NOT_CANDIDATE`
      // (`eval.mjs:265-268`, `:466`) *in addition to* the item and hours
      // checks below, so eligibility never short-circuits them: an item of
      // another place at a non-candidate place is both violations.
      const eligible = isEligiblePlace(place, place.menuItems);

      if (!eligible) {
        violations.push({
          code: 'PLACE_NOT_CANDIDATE',
          path: entry.path,
          message: `Place ${JSON.stringify(entry.stop.placeId)} is not a candidate: its opening hours, ticket price or menu is not usable trusted data.`,
        });
      }

      // V1 - every selected item must belong to that place.
      for (const item of entry.stop.selectedItems) {
        if (!place.menuItems.some((menu) => menu.itemId === item.itemId)) {
          violations.push({
            code: 'ITEM_NOT_FOUND',
            path: `${entry.path}.selectedItems`,
            message: `No menu item ${JSON.stringify(item.itemId)} at place ${JSON.stringify(entry.stop.placeId)}.`,
          });
        }
      }

      // V2 - opening hours of the weekday the stop starts on.
      // Missing hours are never read as "open": the eligibility check above
      // already refused such a place as `PLACE_NOT_CANDIDATE`.
      if (place.openingHours) {
        const weekday = weekdayOf(entry.startDate);
        const intervals = intervalsOf(place, weekday);
        const fits = intervals.some(
          (interval) =>
            interval.open <= entry.startMin && entry.endMin <= interval.close,
        );

        if (!fits) {
          violations.push({
            code: 'CLOSED',
            path: entry.path,
            message: `Place ${JSON.stringify(entry.stop.placeId)} is not open for the whole stop on ${entry.startDate}.`,
          });
        }
      }

      // V5 - outdoor stops in the rain.
      if (place.indoorOutdoor === 'outdoor') {
        const wet: string[] = [];

        for (
          let hour = Math.floor(entry.startMin / 60);
          hour < Math.ceil(entry.endMin / 60);
          hour++
        ) {
          // Every hour maps to its own calendar date: an overnight stop past
          // midnight belongs to the next Vietnam local date, not to the date
          // the stop started on.
          const date = addDays(entry.startDate, Math.floor(hour / 24));
          const hourOfDay = ((hour % 24) + 24) % 24;

          // Outside the window no forecast exists and the rule does not
          // apply, exactly like `inForecast` in eval.mjs:324-327 / :478.
          if (!inForecast(asOf, date)) {
            continue;
          }

          const rain = await sources.rainAt(date, hourOfDay);

          if (rain === null) {
            violations.push({
              code: 'WEATHER_DATA_MISSING',
              path: entry.path,
              message: `No rain forecast for ${date} hour ${hourOfDay}, so the outdoor stop cannot be checked.`,
            });
          } else if (rain > RAIN_ABOVE_PERCENT) {
            wet.push(`${date} ${hourOfDay}:00 ${rain}%`);
          }
        }

        if (wet.length > 0) {
          violations.push({
            code: 'RAIN',
            path: entry.path,
            message: `Outdoor stop with a chance of rain above ${RAIN_ABOVE_PERCENT}%: ${wet.join(', ')}.`,
          });
        }
      }
    }
  }

  // V3 - travel time, from the starting point when there is one, then
  // between consecutive stops of the same day.
  for (const date of new Set(indexed.map((entry) => entry.date))) {
    const ofDay = indexed
      .filter((entry) => entry.date === date)
      .sort((left, right) => left.startMin - right.startMin);

    let previousNode: string | null = trip?.startingPoint ?? null;
    let previousEnd = trip?.fromMinute ?? 0;
    let previousLabel = trip
      ? `the starting point ${JSON.stringify(trip.startingPoint)}`
      : 'the previous stop';

    for (let i = 0; i < ofDay.length; i++) {
      const current = ofDay[i]!;

      // An unknown place cannot lend a travel time to the next stop; V1
      // already reported it (eval.mjs:506-507).
      if (placeByPath.get(current.path) === null) {
        previousNode = null;
        continue;
      }

      // eval.mjs:508: a first stop that begins before the requested hours
      // start is not judged against the starting point.
      const exemptFromStart =
        i === 0 && trip !== undefined && current.startMin < trip.fromMinute;

      if (previousNode !== null && !exemptFromStart) {
        const need = await sources.travelMinutes(
          previousNode,
          current.stop.placeId,
        );

        const gap = current.startMin - previousEnd;

        if (need === null) {
          violations.push({
            code: 'TRAVEL_TIME',
            path: current.path,
            message: `No known motorbike time from ${previousLabel} to ${current.stop.placeId}.`,
          });
        } else if (gap < 0) {
          violations.push({
            code: 'TRAVEL_TIME',
            path: current.path,
            message: `The stop starts before ${previousLabel} ends.`,
          });
        } else if (need > gap) {
          violations.push({
            code: 'TRAVEL_TIME',
            path: current.path,
            message: `${need} min of motorbike needed from ${previousLabel}, the gap is ${gap} min.`,
          });
        }
      }

      previousNode = current.stop.placeId;
      previousEnd = current.endMin;
      previousLabel = `stop ${JSON.stringify(current.stop.placeId)}`;
    }
  }

  return violations;
}

/** Re-exported so callers do not re-implement the clock parsing. */
export { parseClockTime };
