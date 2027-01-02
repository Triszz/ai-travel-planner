import { Logger } from '@nestjs/common';

import { FORECAST_DAYS, RAIN_HOURS } from '../agent/domain/weather.js';
import type { Clock } from '../common/clock.js';
import {
  isForecastable,
  type WeatherDayResult,
  type WeatherProvider,
  type WeatherQuery,
} from './weather-provider.js';

const ENDPOINT = 'https://api.open-meteo.com/v1/forecast';
const VARIABLE = 'precipitation_probability';
const TIMEZONE = 'Asia/Ho_Chi_Minh';

/** Central Ho Chi Minh City, the location `data/weather.json` was built for. */
const LOCATION = { latitude: 10.7769, longitude: 106.7009 };

export const WEATHER_CACHE_TTL_MS = 30 * 60_000;
export const WEATHER_CACHE_CAPACITY = 32;
export const WEATHER_TIMEOUT_MS = 5_000;

interface Forecast {
  readonly retrievedAt: Date;
  readonly days: ReadonlyMap<string, readonly (number | null)[]>;
}

export interface OpenMeteoOptions {
  readonly clock: Clock;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly capacity?: number;
  readonly location?: { readonly latitude: number; readonly longitude: number };
}

/** The live forecast. Failures are reported, never cached or hidden. */
export class OpenMeteoWeatherProvider implements WeatherProvider {
  readonly source = 'open-meteo';

  private readonly logger = new Logger(OpenMeteoWeatherProvider.name);
  private readonly cache = new Map<string, Forecast>();
  private readonly pending = new Map<string, Promise<Forecast>>();

  constructor(private readonly options: OpenMeteoOptions) {}

  async day(query: WeatherQuery): Promise<WeatherDayResult> {
    const { date } = query;

    if (!isForecastable(query)) {
      return { outcome: 'OUT_OF_RANGE', date };
    }

    let forecast: Forecast;

    try {
      forecast = await this.forecast(query.asOf, query.fresh === true);
    } catch (error) {
      this.logger.warn(
        `forecast asOf=${query.asOf} failed: ${error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error'}`,
      );
      return { outcome: 'PROVIDER_ERROR', date };
    }

    const rain = forecast.days.get(date);

    return rain === undefined
      ? { outcome: 'DATA_MISSING', date }
      : {
          outcome: 'AVAILABLE',
          date,
          rain,
          retrievedAt: forecast.retrievedAt.toISOString(),
        };
  }

  private forecast(asOf: string, fresh: boolean): Promise<Forecast> {
    // The URL names the location, the variable and the range, so it is the key.
    const key = this.urlFor(asOf);
    const cached = this.cache.get(key);

    if (cached !== undefined) {
      const age =
        this.options.clock.now().getTime() - cached.retrievedAt.getTime();

      if (age >= WEATHER_CACHE_TTL_MS) {
        this.cache.delete(key);
      } else if (!fresh) {
        return Promise.resolve(cached);
      }
    }

    const running = this.pending.get(key);

    if (running !== undefined) {
      return running;
    }

    const request = this.load(key).finally(() => this.pending.delete(key));
    this.pending.set(key, request);

    return request;
  }

  private urlFor(asOf: string): string {
    const { latitude, longitude } = this.options.location ?? LOCATION;
    const last = new Date(
      Date.parse(`${asOf}T00:00:00Z`) + (FORECAST_DAYS - 1) * 86_400_000,
    )
      .toISOString()
      .slice(0, 10);

    return `${ENDPOINT}?${new URLSearchParams({
      latitude: String(latitude),
      longitude: String(longitude),
      hourly: VARIABLE,
      timezone: TIMEZONE,
      start_date: asOf,
      end_date: last,
    }).toString()}`;
  }

  private async load(url: string): Promise<Forecast> {
    const response = await (this.options.fetch ?? fetch)(url, {
      signal: AbortSignal.timeout(this.options.timeoutMs ?? WEATHER_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`Open-Meteo answered HTTP ${response.status}`);
    }

    const forecast: Forecast = {
      days: parseDays(await response.json()),
      retrievedAt: this.options.clock.now(),
    };

    this.cache.delete(url);
    this.cache.set(url, forecast);

    while (
      this.cache.size > (this.options.capacity ?? WEATHER_CACHE_CAPACITY)
    ) {
      this.cache.delete(this.cache.keys().next().value!);
    }

    return forecast;
  }
}

/** Throws on any shape that cannot be trusted; an absent hour stays `null`. */
function parseDays(body: unknown): Map<string, (number | null)[]> {
  const hourly = (body as { hourly?: Record<string, unknown> } | null)?.hourly;
  const times = hourly?.time;
  const values = hourly?.[VARIABLE];

  if (
    !Array.isArray(times) ||
    !Array.isArray(values) ||
    times.length !== values.length
  ) {
    throw new Error('Open-Meteo returned an unexpected body');
  }

  const days = new Map<string, (number | null)[]>();

  times.forEach((time: unknown, index) => {
    const match =
      typeof time === 'string'
        ? /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):00$/.exec(time)
        : null;
    const value: unknown = values[index];

    if (
      match === null ||
      (value !== null &&
        (typeof value !== 'number' || !(value >= 0 && value <= 100)))
    ) {
      throw new Error('Open-Meteo returned an invalid hourly value');
    }

    const date = match[1]!;
    const rain =
      days.get(date) ?? new Array<number | null>(RAIN_HOURS).fill(null);

    rain[Number(match[2])] = value;
    days.set(date, rain);
  });

  return days;
}
