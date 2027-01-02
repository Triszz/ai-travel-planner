/**
 * Weather domain logic.
 *
 * The frozen weather file (`data/weather.json`) publishes, per date:
 *
 * - `rain`: 24 hourly precipitation probabilities (0-100), or `null` for an
 *   hour with no value.
 * - `holiday`: a holiday name, or `null` when the date is not a public holiday.
 *
 * The forecast window is **7 days, counting `asOf` as day 1** (the evaluator's
 * rule), so the last covered day is `asOf + 6`.
 *
 * Missing data is never treated as "no rain". A missing hour or date is
 * reported as `no-data` so the caller can refuse the plan rather than accept
 * it as safe.
 */

export interface WeatherDay {
  readonly holiday: string | null;
  readonly rain: readonly (number | null)[];
}

export interface Weather {
  readonly days: ReadonlyMap<string, WeatherDay>;
}

export type WeatherLookup =
  | {
      readonly kind: 'found';
      readonly holiday: string | null;
      readonly rain: readonly (number | null)[];
    }
  | { readonly kind: 'no-data' };

export type RainLookup =
  | { readonly kind: 'found'; readonly percent: number }
  | { readonly kind: 'no-data' };

/** The number of days the forecast covers, counting `asOf` as day 1. */
export const FORECAST_DAYS = 7;

/** The number of hourly rain values a day must publish (eval.mjs:258). */
export const RAIN_HOURS = 24;

export function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const parsed = new Date(`${value}T00:00:00Z`);

  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function isRainArray(value: unknown): value is (number | null)[] {
  // travel-eval/README.md and eval.mjs:258 both require exactly 24 values,
  // one per hour. Any other length is malformed data, not a shorter day.
  return (
    Array.isArray(value) &&
    value.length === RAIN_HOURS &&
    value.every(
      (entry) =>
        entry === null ||
        (typeof entry === 'number' &&
          Number.isInteger(entry) &&
          entry >= 0 &&
          entry <= 100),
    )
  );
}

/**
 * Builds a {@link Weather} from the raw JSON.
 *
 * Returns `null` when the structure is not usable: a bad date key, a rain
 * value outside 0-100, or a holiday that is neither a string nor null.
 */
export function buildWeather(raw: unknown): Weather | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }

  const days = (raw as Record<string, unknown>).days;

  if (typeof days !== 'object' || days === null || Array.isArray(days)) {
    return null;
  }

  const parsed = new Map<string, WeatherDay>();

  for (const [date, day] of Object.entries(days as Record<string, unknown>)) {
    if (!isRealDate(date)) {
      return null;
    }

    if (typeof day !== 'object' || day === null || Array.isArray(day)) {
      return null;
    }

    const { holiday, rain } = day as Record<string, unknown>;

    if (holiday !== null && typeof holiday !== 'string') {
      return null;
    }

    if (!isRainArray(rain)) {
      return null;
    }

    parsed.set(date, { holiday, rain: [...rain] });
  }

  return { days: parsed };
}

function toUtcDay(date: string): number | null {
  if (!isRealDate(date)) {
    return null;
  }

  return Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
}

/**
 * Whether a date is inside the forecast window: `asOf` is day 1 and
 * `asOf + 6` is the last covered day.
 */
export function isInForecastWindow(asOf: string, date: string): boolean {
  const start = toUtcDay(asOf);
  const target = toUtcDay(date);

  if (start === null || target === null) {
    return false;
  }

  const offset = target - start;

  return offset >= 0 && offset < FORECAST_DAYS;
}

/** The weather of a date, or `no-data` when the file has no entry for it. */
export function forecastDay(weather: Weather, date: string): WeatherLookup {
  const day = weather.days.get(date);

  if (!day) {
    return { kind: 'no-data' };
  }

  return { kind: 'found', holiday: day.holiday, rain: day.rain };
}

/**
 * The rain probability at a given hour.
 *
 * An invalid hour, an hour past the published array, or a `null` entry is
 * `no-data`, never 0. The 60% threshold belongs to the validator, not here.
 */
export function rainAt(
  weather: Weather,
  date: string,
  hour: number,
): RainLookup {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    return { kind: 'no-data' };
  }

  const day = weather.days.get(date);

  if (!day) {
    return { kind: 'no-data' };
  }

  const percent = day.rain[hour];

  if (percent === null || percent === undefined) {
    return { kind: 'no-data' };
  }

  return { kind: 'found', percent };
}

/** The window a request needs rain data for, in minutes from midnight. */
export interface RainCoverageWindow {
  /** The forecast anchor date (day 1 of the window). */
  readonly asOf: string;
  /** The requested dates. */
  readonly dates: readonly string[];
  /** Start of the requested hours, in minutes from midnight, inclusive. */
  readonly fromMinute: number;
  /** End of the requested hours, in minutes from midnight, exclusive. */
  readonly toMinute: number;
}

/** The first required rain value the data cannot supply. */
export interface MissingRainCoverage {
  readonly date: string;
  /** The missing hour, or null when the whole date is absent. */
  readonly hour: number | null;
}

/**
 * The first hour of the request's forecast window the weather cannot decide,
 * or `null` when every required hour has a value.
 *
 * A `null` element is a legal *response* (`eval.mjs:259`), but the evaluator
 * refuses a *request* whose forecast window has no decidable value, because
 * the rain rule would otherwise be silently skipped (`eval.mjs:308-315`):
 *
 *     if (!day) { err(`weather.json has no rain for ${d}, ...`); continue; }
 *     if (day.rain[h] === null || day.rain[h] === undefined) { err(...); break; }
 *
 * `travel-eval/README.md:157-158` states the same rule: every hour requested
 * inside the forecast window must have a value, or the data is wrong.
 *
 * This answers "can the required window be decided?" and never "is it dry?":
 * unknown rain is a data problem, not 0%.
 */
export function missingRainCoverage(
  weather: Weather | null,
  window: RainCoverageWindow,
): MissingRainCoverage | null {
  // Same half-open hour span the RAIN rule walks (`plan-rules.ts`): a stop
  // ending at 13:00 does not touch the 13:00 hour.
  const firstHour = Math.floor(window.fromMinute / 60);
  const lastHour = Math.ceil(window.toMinute / 60);

  for (const date of window.dates) {
    // Outside the forecast no one has data, and the rule does not apply.
    if (!isInForecastWindow(window.asOf, date)) {
      continue;
    }

    const day = weather?.days.get(date) ?? null;

    if (!day) {
      return { date, hour: null };
    }

    for (let hour = firstHour; hour < lastHour; hour++) {
      const percent = day.rain[hour];

      if (percent === null || percent === undefined) {
        return { date, hour };
      }
    }
  }

  return null;
}
