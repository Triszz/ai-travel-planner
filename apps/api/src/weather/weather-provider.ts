import { isInForecastWindow, isRealDate } from '../agent/domain/weather.js';

/**
 * The shared weather contract (`F4-F5-INTEGRATION-CONTRACT.md` §17).
 *
 * The four outcomes stay separate on purpose: only `OUT_OF_RANGE` lets a plan
 * through without a rain check, and it is never the same as "dry".
 */
export type WeatherOutcome =
  'AVAILABLE' | 'OUT_OF_RANGE' | 'DATA_MISSING' | 'PROVIDER_ERROR';

export interface WeatherQuery {
  /** The Vietnam date planning or validation happens on, never the trip date. */
  readonly asOf: string;
  readonly date: string;
  /** Bypass a cached forecast. */
  readonly fresh?: boolean;
}

export type WeatherDayResult =
  | {
      readonly outcome: 'AVAILABLE';
      readonly date: string;
      /** 24 hourly probabilities; `null` is unknown, never 0%. */
      readonly rain: readonly (number | null)[];
      readonly retrievedAt: string;
    }
  | {
      readonly outcome: Exclude<WeatherOutcome, 'AVAILABLE'>;
      readonly date: string;
    };

export interface WeatherProvider {
  readonly source: string;
  day(query: WeatherQuery): Promise<WeatherDayResult>;
}

export const WEATHER_PROVIDER = Symbol('WEATHER_PROVIDER');

/**
 * Whether the query is inside the product's 7-day window.
 *
 * A malformed date throws: reporting it as `OUT_OF_RANGE` would skip the rain
 * rule because of a programming error.
 */
export function isForecastable({ asOf, date }: WeatherQuery): boolean {
  if (!isRealDate(asOf) || !isRealDate(date)) {
    throw new RangeError(
      `Weather query needs real dates, got asOf=${JSON.stringify(asOf)} date=${JSON.stringify(date)}.`,
    );
  }

  return isInForecastWindow(asOf, date);
}
