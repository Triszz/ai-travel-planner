import { describe, expect, it } from 'vitest';

import {
  buildWeather,
  forecastDay,
  isInForecastWindow,
  missingRainCoverage,
  rainAt,
  type Weather,
} from './weather.js';

/** A 24-hour rain array: the given values at hours 0..n, 0 elsewhere. */
function day(values: (number | null)[]): (number | null)[] {
  return Array.from({ length: 24 }, (_, hour) =>
    hour < values.length ? values[hour]! : 0,
  );
}

const raw = {
  source: 'Open-Meteo forecast',
  timezone: 'Asia/Ho_Chi_Minh',
  days: {
    '2026-12-14': { holiday: null, rain: day([0, 5, 60, 61]) },
    '2026-12-15': { holiday: 'Test holiday', rain: day([6, 2]) },
    '2026-12-16': { holiday: null, rain: day([null, 3]) },
  },
};

function weather(): Weather {
  const built = buildWeather(raw);

  if (!built) {
    throw new Error('fixture must build');
  }

  return built;
}

/** 2026-12-14 is the asOf day (day 1), so 2026-12-20 is day 7 (the last). */
const AS_OF = '2026-12-14';

describe('buildWeather', () => {
  it('WX-01: keeps the published days and their rain arrays', () => {
    expect(weather().days.get('2026-12-14')?.rain.slice(0, 4)).toEqual([
      0, 5, 60, 61,
    ]);
  });

  it('WX-02: keeps a holiday string and a null holiday', () => {
    expect(weather().days.get('2026-12-14')?.holiday).toBeNull();
    expect(weather().days.get('2026-12-15')?.holiday).toBe('Test holiday');
  });

  it('WX-03: rejects a malformed day and a non-object', () => {
    expect(buildWeather(null)).toBeNull();
    expect(
      buildWeather({ days: { '2026-12-14': { holiday: null, rain: 'x' } } }),
    ).toBeNull();
    expect(
      buildWeather({ days: { '2026-12-14': { holiday: 5, rain: [1] } } }),
    ).toBeNull();
  });

  it('WX-04: rejects a rain value that is not a percentage', () => {
    expect(
      buildWeather({ days: { '2026-12-14': { holiday: null, rain: [101] } } }),
    ).toBeNull();
    expect(
      buildWeather({ days: { '2026-12-14': { holiday: null, rain: [-1] } } }),
    ).toBeNull();
  });

  it('WX-05: rejects a day key that is not a real date', () => {
    expect(
      buildWeather({ days: { '2026-02-30': { holiday: null, rain: [1] } } }),
    ).toBeNull();
  });

  it('WX-13: requires exactly 24 hourly rain values', () => {
    const hours = (count: number) => Array.from({ length: count }, () => 10);

    expect(
      buildWeather({ days: { '2026-12-14': { holiday: null, rain: [] } } }),
    ).toBeNull();
    expect(
      buildWeather({
        days: { '2026-12-14': { holiday: null, rain: hours(23) } },
      }),
    ).toBeNull();
    expect(
      buildWeather({
        days: { '2026-12-14': { holiday: null, rain: hours(24) } },
      }),
    ).not.toBeNull();
    expect(
      buildWeather({
        days: { '2026-12-14': { holiday: null, rain: hours(25) } },
      }),
    ).toBeNull();
  });

  it('WX-14: keeps a null hourly value as missing data, never zero', () => {
    const rain = Array.from({ length: 24 }, (_, hour) =>
      hour === 5 ? null : 10,
    );
    const built = buildWeather({
      days: { '2026-12-14': { holiday: null, rain } },
    });

    if (!built) {
      throw new Error('fixture must build');
    }

    expect(rainAt(built, '2026-12-14', 5)).toEqual({ kind: 'no-data' });
    expect(rainAt(built, '2026-12-14', 6)).toEqual({
      kind: 'found',
      percent: 10,
    });
  });
});

describe('isInForecastWindow', () => {
  it('WX-06: asOf is day 1 and asOf + 6 is the last day', () => {
    expect(isInForecastWindow(AS_OF, AS_OF)).toBe(true);
    expect(isInForecastWindow(AS_OF, '2026-12-20')).toBe(true);
  });

  it('WX-07: the day before asOf and asOf + 7 are outside', () => {
    expect(isInForecastWindow(AS_OF, '2026-12-13')).toBe(false);
    expect(isInForecastWindow(AS_OF, '2026-12-21')).toBe(false);
  });
});

describe('forecastDay and rainAt', () => {
  it('WX-08: an unknown date is no-data, never zero rain', () => {
    expect(forecastDay(weather(), '2026-12-30')).toEqual({ kind: 'no-data' });
  });

  it('WX-09: a known date returns its day', () => {
    expect(forecastDay(weather(), '2026-12-15')).toEqual({
      kind: 'found',
      holiday: 'Test holiday',
      rain: day([6, 2]),
    });
  });

  it('WX-10: 60% is allowed but is reported as-is; the rule is the caller s', () => {
    expect(rainAt(weather(), '2026-12-14', 2)).toEqual({
      kind: 'found',
      percent: 60,
    });
    expect(rainAt(weather(), '2026-12-14', 3)).toEqual({
      kind: 'found',
      percent: 61,
    });
  });

  it('WX-11: a null rain entry is no-data, and every valid hour exists', () => {
    expect(rainAt(weather(), '2026-12-16', 0)).toEqual({ kind: 'no-data' });
    // A day that passes buildWeather has all 24 hours, so hour 23 is present.
    expect(rainAt(weather(), '2026-12-14', 23)).toEqual({
      kind: 'found',
      percent: 0,
    });
  });

  it('WX-12: an invalid hour is not-data', () => {
    expect(rainAt(weather(), '2026-12-14', 24)).toEqual({ kind: 'no-data' });
    expect(rainAt(weather(), '2026-12-14', -1)).toEqual({ kind: 'no-data' });
    expect(rainAt(weather(), '2026-12-14', 1.5)).toEqual({ kind: 'no-data' });
  });
});

/**
 * R-7 (M3-R4 audit): a `null` inside the *response* is allowed, but a `null`
 * inside the *required request window* is a data error.
 *
 * The evaluator accepts `null` elements (`eval.mjs:259`) yet refuses a request
 * whose forecast window has no decidable value (`eval.mjs:308-315`), and
 * `travel-eval/README.md:157-158` states it plainly: "Every hour requested
 * inside the forecast window must have a value. If one is missing, the data is
 * wrong, and the eval stops with exit code 2."
 *
 * The two are not in tension: the response may be incomplete, but a request
 * that needs a window the data cannot decide is rejected rather than judged.
 */
describe('missingRainCoverage (R-7)', () => {
  /** `asOf` 2026-12-14, hours 09:00-11:00, so hours 9 and 10 are required. */
  const window = { fromMinute: 9 * 60, toMinute: 11 * 60 };

  it('WX-15: full coverage for the required window is no problem', () => {
    expect(
      missingRainCoverage(weather(), {
        asOf: AS_OF,
        dates: ['2026-12-14'],
        ...window,
      }),
    ).toBeNull();
  });

  it('WX-16: a null hour inside the required window is reported', () => {
    // 2026-12-16 hour 0 is null in the fixture; a 00:00-01:00 window needs it.
    expect(
      missingRainCoverage(weather(), {
        asOf: AS_OF,
        dates: ['2026-12-16'],
        fromMinute: 0,
        toMinute: 60,
      }),
    ).toEqual({ date: '2026-12-16', hour: 0 });
  });

  it('WX-17: a null hour outside the required window is not reported', () => {
    // The same null hour, with a window that does not reach it.
    expect(
      missingRainCoverage(weather(), {
        asOf: AS_OF,
        dates: ['2026-12-16'],
        fromMinute: 9 * 60,
        toMinute: 11 * 60,
      }),
    ).toBeNull();
  });

  it('WX-18: a date inside the window with no day at all is reported', () => {
    expect(
      missingRainCoverage(weather(), {
        asOf: AS_OF,
        dates: ['2026-12-17'],
        ...window,
      }),
    ).toEqual({ date: '2026-12-17', hour: null });
  });

  it('WX-19: a date outside the forecast window is never required', () => {
    // Past asOf + 6 nobody has a forecast, so the rule does not apply.
    expect(
      missingRainCoverage(weather(), {
        asOf: AS_OF,
        dates: ['2026-12-21'],
        ...window,
      }),
    ).toBeNull();
  });

  it('WX-20: a missing weather file is incomplete coverage, never dry', () => {
    expect(
      missingRainCoverage(null, {
        asOf: AS_OF,
        dates: ['2026-12-14'],
        ...window,
      }),
    ).toEqual({ date: '2026-12-14', hour: null });
  });

  it('WX-21: a stop ending at 11:00 does not require the 11:00 hour', () => {
    // Same half-open window the RAIN rule uses: [from, to).
    expect(
      missingRainCoverage(weather(), {
        asOf: AS_OF,
        dates: ['2026-12-14'],
        fromMinute: 9 * 60,
        toMinute: 11 * 60,
      }),
    ).toBeNull();
  });
});
