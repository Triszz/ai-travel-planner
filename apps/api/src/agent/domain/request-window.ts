import { parseClockTime } from '../../places/domain/opening-hours.js';

/**
 * The trip window of one authenticated request.
 *
 * The evaluator's request model (`travel-eval/README.md`, `eval.mjs:296-313`)
 * makes `hours` and `startingPoint` mandatory parts of a request: every day
 * starts from the starting point at `hours.from`, and no stop may lie outside
 * `hours.from`..`hours.to`. The same three values are what the M6 rules need
 * to check the first travel leg and the requested window, so the HTTP request
 * carries them and the backend passes them down unchanged.
 *
 * Nothing here is identity or authorization: they are the user's own planning
 * intent, validated as data. Who the user is, which group they may use and
 * what that group may spend stay server-derived.
 */
export interface RequestWindow {
  /** Clock time `HH:MM`, local Vietnam time (UTC+7, no daylight saving). */
  readonly hoursFrom: string;
  /** Clock time `HH:MM`, strictly after `hoursFrom`, same day. */
  readonly hoursTo: string;
  /** The place id every day starts from. */
  readonly startingPoint: string;
}

/** The longest accepted starting point, a place id. */
export const MAX_STARTING_POINT_LENGTH = 200;

/** The evaluator's clock format, `HH:MM` on a 24-hour clock. */
export function isClockTime(value: unknown): value is string {
  return typeof value === 'string' && parseClockTime(value) !== null;
}

/**
 * Minutes from midnight, or `null` when the value is not a clock time.
 *
 * `parseClockTime` accepts the opening-hours form up to `26:00` (an overnight
 * closing). A request window is a single day, so `26:00` is refused here: the
 * window would otherwise be read as a different day than it names.
 */
export function requestMinuteOfDay(value: string): number | null {
  const minute = parseClockTime(value);

  if (minute === null || minute > 24 * 60) {
    return null;
  }

  return minute;
}

/**
 * Why this window is not usable, or `null` when it is.
 *
 * A window whose end is not after its start is rejected rather than read as
 * "until tomorrow": the evaluator applies `hours` to each requested date, and
 * a stop is judged against the same day's window.
 */
export function requestWindowProblem(window: RequestWindow): string | null {
  const from = requestMinuteOfDay(window.hoursFrom);
  const to = requestMinuteOfDay(window.hoursTo);

  if (from === null || to === null) {
    return 'hours must be clock times, HH:MM.';
  }

  if (from >= to) {
    return 'hoursFrom must be before hoursTo.';
  }

  return null;
}
