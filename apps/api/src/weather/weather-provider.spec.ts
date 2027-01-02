import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildWeather } from '../agent/domain/weather.js';
import { FixtureWeatherProvider } from './fixture-weather.provider.js';
import {
  OpenMeteoWeatherProvider,
  WEATHER_CACHE_TTL_MS,
  type OpenMeteoOptions,
} from './open-meteo.provider.js';

const ASOF = '2027-01-02';
const DAY_7 = '2027-01-08';
const DAY_8 = '2027-01-09';

function datesFrom(start: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) =>
    new Date(Date.parse(`${start}T00:00:00Z`) + index * 86_400_000)
      .toISOString()
      .slice(0, 10),
  );
}

function bodyOf(dates: readonly string[], value: number | null = 10) {
  const time = dates.flatMap((date) =>
    Array.from(
      { length: 24 },
      (_, hour) => `${date}T${String(hour).padStart(2, '0')}:00`,
    ),
  );

  return {
    hourly: {
      time,
      precipitation_probability: time.map((): unknown => value),
    },
  };
}

function setup(
  respond: (url: URL, signal: AbortSignal) => Promise<Response> | Response = (
    url,
  ) => Response.json(bodyOf(datesFrom(url.searchParams.get('start_date')!, 7))),
  options: Partial<OpenMeteoOptions> = {},
) {
  let now = Date.parse('2027-01-02T03:00:00Z');
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) =>
    respond(new URL(String(input)), init!.signal!),
  );
  const provider = new OpenMeteoWeatherProvider({
    clock: { now: () => new Date(now) },
    fetch: fetchMock as unknown as typeof fetch,
    ...options,
  });

  return {
    provider,
    fetchMock,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('OpenMeteoWeatherProvider', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('requests the 7-day Vietnam window and returns an available day', async () => {
    const { provider, fetchMock } = setup();

    expect(await provider.day({ asOf: ASOF, date: DAY_7 })).toEqual({
      outcome: 'AVAILABLE',
      date: DAY_7,
      rain: new Array(24).fill(10),
      retrievedAt: '2027-01-02T03:00:00.000Z',
    });

    const params = new URL(String(fetchMock.mock.calls[0]![0])).searchParams;
    expect(Object.fromEntries(params)).toEqual({
      latitude: '10.7769',
      longitude: '106.7009',
      hourly: 'precipitation_probability',
      timezone: 'Asia/Ho_Chi_Minh',
      start_date: ASOF,
      end_date: DAY_7,
    });
  });

  it.each([DAY_8, '2027-01-01'])(
    'answers OUT_OF_RANGE for %s without a provider call',
    async (date) => {
      const { provider, fetchMock } = setup();

      expect(await provider.day({ asOf: ASOF, date })).toEqual({
        outcome: 'OUT_OF_RANGE',
        date,
      });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('throws on a malformed date instead of calling it out of range', async () => {
    const { provider } = setup();

    await expect(provider.day({ asOf: '', date: ASOF })).rejects.toThrow(
      RangeError,
    );
    await expect(
      provider.day({ asOf: ASOF, date: '2027-02-30' }),
    ).rejects.toThrow(RangeError);
  });

  it('reports an absent date as DATA_MISSING', async () => {
    const { provider } = setup(() => Response.json(bodyOf(datesFrom(ASOF, 6))));

    expect(await provider.day({ asOf: ASOF, date: DAY_7 })).toEqual({
      outcome: 'DATA_MISSING',
      date: DAY_7,
    });
  });

  it('keeps null and absent hours unknown', async () => {
    const body = bodyOf([ASOF]);
    body.hourly.precipitation_probability[9] = null;
    body.hourly.time.pop();
    body.hourly.precipitation_probability.pop();
    const { provider } = setup(() => Response.json(body));

    const result = await provider.day({ asOf: ASOF, date: ASOF });

    expect(result.outcome).toBe('AVAILABLE');
    if (result.outcome !== 'AVAILABLE') return;
    expect(result.rain).toHaveLength(24);
    expect(result.rain[8]).toBe(10);
    expect(result.rain[9]).toBeNull();
    expect(result.rain[23]).toBeNull();
  });

  const invalidValue = bodyOf([ASOF]);
  invalidValue.hourly.precipitation_probability[0] = 101;
  const shortValues = bodyOf([ASOF]);
  shortValues.hourly.precipitation_probability.pop();

  it.each<[string, () => Response]>([
    ['HTTP 500', () => new Response('{}', { status: 500 })],
    ['HTTP 429', () => new Response('{}', { status: 429 })],
    ['a non-JSON body', () => new Response('<html>')],
    ['a null body', () => Response.json(null)],
    ['a body without hourly data', () => Response.json({})],
    ['a value above 100', () => Response.json(invalidValue)],
    ['arrays of different lengths', () => Response.json(shortValues)],
  ])('reports %s as PROVIDER_ERROR', async (_name, respond) => {
    const { provider } = setup(respond);

    expect(await provider.day({ asOf: ASOF, date: ASOF })).toEqual({
      outcome: 'PROVIDER_ERROR',
      date: ASOF,
    });
  });

  it('reports a network failure as PROVIDER_ERROR', async () => {
    const { provider } = setup(() => {
      throw new TypeError('fetch failed');
    });

    expect((await provider.day({ asOf: ASOF, date: ASOF })).outcome).toBe(
      'PROVIDER_ERROR',
    );
  });

  it('aborts a slow request and reports PROVIDER_ERROR', async () => {
    const { provider } = setup(
      (_url, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason));
        }),
      { timeoutMs: 20 },
    );

    expect((await provider.day({ asOf: ASOF, date: ASOF })).outcome).toBe(
      'PROVIDER_ERROR',
    );
  });

  it('reuses a forecast for less than 30 minutes only', async () => {
    const { provider, fetchMock, advance } = setup();

    await provider.day({ asOf: ASOF, date: ASOF });
    advance(WEATHER_CACHE_TTL_MS - 1);
    await provider.day({ asOf: ASOF, date: DAY_7 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    advance(1);
    await provider.day({ asOf: ASOF, date: ASOF });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('bypasses the cache for a fresh query and then stores the result', async () => {
    let value = 10;
    const { provider, fetchMock } = setup(() =>
      Response.json(bodyOf([ASOF], value)),
    );

    await provider.day({ asOf: ASOF, date: ASOF });
    value = 90;

    for (const fresh of [true, false]) {
      expect(
        await provider.day({ asOf: ASOF, date: ASOF, fresh }),
      ).toMatchObject({ rain: new Array(24).fill(90) });
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('never hides a failure behind cached data', async () => {
    let failing = false;
    const { provider, advance } = setup(() =>
      failing
        ? new Response('{}', { status: 503 })
        : Response.json(bodyOf([ASOF])),
    );
    const query = { asOf: ASOF, date: ASOF };

    await provider.day(query);
    failing = true;
    expect((await provider.day({ ...query, fresh: true })).outcome).toBe(
      'PROVIDER_ERROR',
    );

    advance(WEATHER_CACHE_TTL_MS);
    expect((await provider.day(query)).outcome).toBe('PROVIDER_ERROR');

    // The failure itself is not cached.
    failing = false;
    expect((await provider.day(query)).outcome).toBe('AVAILABLE');
  });

  it('shares one call between concurrent identical queries', async () => {
    const { provider, fetchMock } = setup();

    await Promise.all(
      datesFrom(ASOF, 7).map((date) => provider.day({ asOf: ASOF, date })),
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keys by range and evicts the oldest entry at capacity', async () => {
    const { provider, fetchMock } = setup(undefined, { capacity: 2 });
    const ask = (date: string) => provider.day({ asOf: date, date });

    await ask('2027-01-02');
    await ask('2027-01-03');
    await ask('2027-01-04');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await ask('2027-01-04');
    await ask('2027-01-03');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await ask('2027-01-02');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});

describe('FixtureWeatherProvider', () => {
  const weather = buildWeather({
    days: { [ASOF]: { holiday: null, rain: new Array(24).fill(70) } },
  });

  it('classifies dates like the live provider', async () => {
    const provider = new FixtureWeatherProvider(weather);

    expect(await provider.day({ asOf: ASOF, date: ASOF })).toMatchObject({
      outcome: 'AVAILABLE',
      rain: new Array(24).fill(70),
    });
    expect((await provider.day({ asOf: ASOF, date: DAY_7 })).outcome).toBe(
      'DATA_MISSING',
    );
    expect((await provider.day({ asOf: ASOF, date: DAY_8 })).outcome).toBe(
      'OUT_OF_RANGE',
    );
  });

  it('treats an unreadable file as DATA_MISSING', async () => {
    expect(
      (await new FixtureWeatherProvider(null).day({ asOf: ASOF, date: ASOF }))
        .outcome,
    ).toBe('DATA_MISSING');
  });
});
