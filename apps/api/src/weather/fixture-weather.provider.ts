import type { Weather } from '../agent/domain/weather.js';
import {
  isForecastable,
  type WeatherDayResult,
  type WeatherProvider,
  type WeatherQuery,
} from './weather-provider.js';

/** Serves a frozen weather file for the eval, the CLI and tests. No network. */
export class FixtureWeatherProvider implements WeatherProvider {
  constructor(
    private readonly weather: Weather | null,
    private readonly retrievedAt = '1970-01-01T00:00:00.000Z',
    readonly source = 'fixture',
  ) {}

  async day(query: WeatherQuery): Promise<WeatherDayResult> {
    const { date } = query;

    if (!isForecastable(query)) {
      return { outcome: 'OUT_OF_RANGE', date };
    }

    const day = this.weather?.days.get(date);

    return day === undefined
      ? { outcome: 'DATA_MISSING', date }
      : {
          outcome: 'AVAILABLE',
          date,
          rain: day.rain,
          retrievedAt: this.retrievedAt,
        };
  }
}
