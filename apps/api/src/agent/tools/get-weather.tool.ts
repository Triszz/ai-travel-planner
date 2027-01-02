import { parseToolArguments } from '../domain/tool-arguments.js';
import { forecastDay, rainAt, type Weather } from '../domain/weather.js';
import type { WeatherProvider } from '../../weather/weather-provider.js';
import { defineTool, fail, ok, type ToolResult } from './tool.js';

/**
 * `get_weather`: hourly rain and the public holiday of a date.
 *
 * A missing date, a missing hour or a `null` probability is `NO_DATA`, never
 * 0% rain: the validator must be able to tell "no rain" from "unknown".
 * The 60% threshold belongs to `validate_plan`, not to this tool.
 */

const ARGUMENTS = {
  date: { kind: 'string', required: true },
  hour: { kind: 'integer', required: false, min: 0, max: 23 },
} as const;

export type WeatherData =
  | {
      readonly date: string;
      readonly holiday: string | null;
      readonly rain: readonly (number | null)[];
    }
  | {
      readonly date: string;
      readonly hour: number;
      readonly rainPercent: number;
      readonly holiday: string | null;
    };

/**
 * What the shared provider answers. Public holidays do not come from it, so
 * the holiday is reported as unverified, never as "no holiday".
 */
export type ProviderWeatherData = {
  readonly date: string;
  readonly holidayStatus: 'UNVERIFIED';
} & (
  | { readonly outcome: 'OUT_OF_RANGE' }
  | {
      readonly outcome: 'AVAILABLE';
      readonly rain: readonly (number | null)[];
    }
  | {
      readonly outcome: 'AVAILABLE';
      readonly hour: number;
      readonly rainPercent: number;
    }
);

export type WeatherLoader = () => Promise<Weather | null>;

async function fromProvider(
  provider: WeatherProvider,
  asOf: string | undefined,
  { date, hour }: { date: string; hour?: number },
): Promise<ToolResult<ProviderWeatherData>> {
  if (asOf === undefined) {
    return fail('NO_DATA', 'The request has no planning date.');
  }

  const day = await provider.day({ asOf, date });
  const base = { date, holidayStatus: 'UNVERIFIED' as const };

  switch (day.outcome) {
    case 'PROVIDER_ERROR':
      return fail(
        'NO_DATA',
        `The weather provider (${provider.source}) is not available.`,
      );
    case 'DATA_MISSING':
      return fail('NO_DATA', `No weather data for ${date}.`);
    case 'OUT_OF_RANGE':
      return ok({ ...base, outcome: day.outcome });
    case 'AVAILABLE': {
      if (hour === undefined) {
        return ok({ ...base, outcome: day.outcome, rain: day.rain });
      }

      const rainPercent = day.rain[hour] ?? null;

      return rainPercent === null
        ? fail('NO_DATA', `No rain value for ${date} at ${hour}:00.`)
        : ok({ ...base, outcome: day.outcome, hour, rainPercent });
    }
  }
}

function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const parsed = new Date(`${value}T00:00:00Z`);

  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

/** Reads the shared provider, or a frozen file for the eval and the CLI. */
export function getWeatherTool(source: WeatherLoader | WeatherProvider) {
  return defineTool({
    name: 'get_weather',
    description:
      'Chance of rain by hour and the public holiday of a date. Use it before putting an outdoor place in a plan. A missing value is reported as unavailable, never as 0% rain. OUT_OF_RANGE means the date is beyond the 7-day forecast: its rain is unknown, not dry.',
    arguments: ARGUMENTS,
    parse(raw: unknown) {
      const parsed = parseToolArguments(raw, ARGUMENTS);

      if (!parsed.ok) {
        return parsed;
      }

      if (!isRealDate(parsed.value.date as string)) {
        return {
          ok: false as const,
          code: 'INVALID_ARGUMENTS' as const,
          message: '"date" must be a real date, YYYY-MM-DD',
        };
      }

      return parsed;
    },
    async execute(
      parsed: { date: string; hour?: number },
      context,
    ): Promise<ToolResult<WeatherData | ProviderWeatherData>> {
      if (typeof source !== 'function') {
        return fromProvider(source, context.asOf, parsed);
      }

      let weather: Weather | null;

      try {
        weather = await source();
      } catch {
        return fail('NO_DATA', 'The weather data is not available.');
      }

      if (!weather) {
        return fail('NO_DATA', 'The weather data is not available.');
      }

      const day = forecastDay(weather, parsed.date);

      if (day.kind === 'no-data') {
        return fail('NO_DATA', `No weather data for ${parsed.date}.`);
      }

      if (parsed.hour === undefined) {
        return ok({ date: parsed.date, holiday: day.holiday, rain: day.rain });
      }

      const rain = rainAt(weather, parsed.date, parsed.hour);

      if (rain.kind === 'no-data') {
        return fail(
          'NO_DATA',
          `No rain value for ${parsed.date} at ${parsed.hour}:00.`,
        );
      }

      return ok({
        date: parsed.date,
        hour: parsed.hour,
        rainPercent: rain.percent,
        holiday: day.holiday,
      });
    },
  });
}
