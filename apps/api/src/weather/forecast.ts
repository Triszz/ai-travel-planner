import {
  isInForecastWindow,
  isRealDate,
  type Weather,
  type WeatherDay,
} from '../agent/domain/weather.js';
import type { WeatherProvider } from './weather-provider.js';

/** The provider could not answer, so no rain rule can be decided. */
export class WeatherProviderError extends Error {
  constructor(readonly date: string) {
    super(`The weather provider failed for ${date}.`);
    this.name = 'WeatherProviderError';
  }
}

export interface WeatherWarning {
  readonly code: 'WEATHER_OUT_OF_RANGE';
  readonly date: string;
  readonly message: string;
}

/** Never worded as dry weather or as a passed check. */
export function outOfRangeWarning(date: string): WeatherWarning {
  return {
    code: 'WEATHER_OUT_OF_RANGE',
    date,
    message: `${date} is outside the 7-day forecast, so its rain was not checked.`,
  };
}

export function outOfRangeWarnings(
  asOf: string,
  dates: Iterable<string>,
): WeatherWarning[] {
  return [...new Set(dates)]
    .filter((date) => !isInForecastWindow(asOf, date))
    .map(outOfRangeWarning);
}

/**
 * The forecast of several dates, in the shape the agent's rules read.
 *
 * A date without data is simply absent, which the coverage check refuses when
 * it is inside the window. A provider failure throws.
 */
export async function loadForecast(
  provider: WeatherProvider,
  asOf: string,
  dates: Iterable<string>,
): Promise<Weather> {
  const days = new Map<string, WeatherDay>();

  await Promise.all(
    [...new Set(dates)].filter(isRealDate).map(async (date) => {
      const day = await provider.day({ asOf, date });

      if (day.outcome === 'PROVIDER_ERROR') {
        throw new WeatherProviderError(date);
      }

      if (day.outcome === 'AVAILABLE') {
        days.set(date, { holiday: null, rain: day.rain });
      }
    }),
  );

  return { days };
}
