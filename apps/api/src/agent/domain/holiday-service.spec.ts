import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { buildWeather, forecastDay } from './weather.js';
import { holidayContextLine } from './holiday-context.js';
import { getWeatherTool } from '../tools/get-weather.tool.js';
import { createReferenceDataLoader } from '../http/reference-data.js';
import { defaultReferenceDataDir } from '../http/reference-data-path.js';

/**
 * T-A4 (Phase B): service-level verification of the established holiday
 * contract.
 *
 * There is no live holiday provider in this codebase. The "holiday service"
 * is the frozen reference file `data/weather.json` (downloaded once from
 * Open-Meteo on 2026-12-09, timezone Asia/Ho_Chi_Minh, HCMC coordinates)
 * plus its schema boundary `buildWeather`, with two consumers that must
 * agree because they read the same loader value:
 *
 * - `holidayContextLine` -> the planning prompt notice (informational);
 * - the `get_weather` tool -> structured `{ date, holiday, rain }` data.
 *
 * Established contract (verified in code, not inferred):
 *
 * - Region: Vietnam / Ho Chi Minh City (`data/weather.json` source note:
 *   "Holidays: no Vietnamese public holiday falls on these dates";
 *   `timezone: "Asia/Ho_Chi_Minh"`). Dates are plain `YYYY-MM-DD` calendar
 *   dates; no timezone conversion is applied to holiday lookup.
 * - Range: whatever dates the frozen file publishes (currently
 *   2026-12-14..2026-12-22, all `holiday: null`). A date outside the file
 *   is `no-data`/`NO_DATA`, never "not a holiday".
 * - Success with holiday: `forecastDay` -> `{ kind: 'found', holiday:
 *   '<name>', rain }`; `get_weather` -> `ok` with `data.holiday` = name;
 *   prompt line names `<date> is a public holiday (<name>)`.
 * - Success without holiday: `holiday: null` in the structured data;
 *   prompt line is `null` (only `found && holiday !== null` adds a line).
 * - Unavailable/malformed source: `buildWeather` returns `null` for the
 *   whole file; `get_weather` answers `NO_DATA` (never a false "no
 *   holiday"); the prompt notice is `null` (planning proceeds — PR-4).
 *   The prompt asymmetry is deliberate and documented: a holiday *hint*
 *   must never fail a run, while the tool must not fabricate weather.
 * - Informational only: no rule in `plan-rules.ts` or the Save validator
 *   reads `holiday`. A holiday never closes a place by itself (H-06).
 *
 * These tests pin that behaviour deterministically. They do not call a
 * live API, and they do not claim the frozen file covers days it does not
 * publish.
 */

const rain24 = (fill = 0): (number | null)[] =>
  Array.from({ length: 24 }, () => fill);

function weatherWith() {
  const built = buildWeather({
    days: {
      '2026-01-01': { holiday: 'Tết Dương lịch', rain: rain24() },
      '2026-12-14': { holiday: null, rain: rain24() },
      '2026-12-15': {
        holiday: 'Ngày Giải phóng miền Nam',
        rain: rain24(),
      },
      '2026-12-31': { holiday: null, rain: rain24() },
      '2027-01-01': { holiday: 'Tết Dương lịch', rain: rain24() },
    },
  });

  if (!built) {
    throw new Error('fixture weather must build');
  }

  return built;
}

const toolContext = { userId: 'u1', groupId: null };

describe('holiday service contract (T-A4)', () => {
  it('H-01: a known holiday date returns the exact structured holiday fields', async () => {
    const weather = weatherWith();

    // Domain lookup: the full structured result, not just non-empty.
    expect(forecastDay(weather, '2026-12-15')).toEqual({
      kind: 'found',
      holiday: 'Ngày Giải phóng miền Nam',
      rain: rain24(),
    });

    // Tool surface: whole-day and per-hour forms both carry the name.
    const tool = getWeatherTool(async () => weather);
    const wholeDay = await tool.run({ date: '2026-12-15' }, toolContext);
    expect(wholeDay).toMatchObject({
      ok: true,
      data: {
        date: '2026-12-15',
        holiday: 'Ngày Giải phóng miền Nam',
      },
    });
    if (wholeDay.ok && 'rain' in wholeDay.data) {
      expect(wholeDay.data.rain).toHaveLength(24);
    } else {
      throw new Error('the whole-day form must carry rain');
    }

    expect(
      await tool.run({ date: '2026-12-15', hour: 10 }, toolContext),
    ).toEqual({
      ok: true,
      data: {
        date: '2026-12-15',
        hour: 10,
        rainPercent: 0,
        holiday: 'Ngày Giải phóng miền Nam',
      },
    });

    // Prompt surface: date and exact name in the notice line.
    const line = holidayContextLine(weather, ['2026-12-15']);
    expect(line).toContain(
      '2026-12-15 is a public holiday (Ngày Giải phóng miền Nam)',
    );
  });

  it('H-02: a successfully checked non-holiday is distinguishable from unavailable data', async () => {
    const weather = weatherWith();
    const tool = getWeatherTool(async () => weather);

    // Checked and not a holiday: ok with holiday null (structured proof
    // the date was found), and no prompt notice.
    const found = await tool.run({ date: '2026-12-14' }, toolContext);
    expect(found).toMatchObject({
      ok: true,
      data: { date: '2026-12-14', holiday: null },
    });
    expect(forecastDay(weather, '2026-12-14')).toEqual({
      kind: 'found',
      holiday: null,
      rain: rain24(),
    });
    expect(holidayContextLine(weather, ['2026-12-14'])).toBeNull();

    // Not in the source at all: unavailable, never "no holiday".
    expect(forecastDay(weather, '2026-06-01')).toEqual({ kind: 'no-data' });
    expect(await tool.run({ date: '2026-06-01' }, toolContext)).toMatchObject({
      ok: false,
      code: 'NO_DATA',
    });
  });

  it('H-03: first/last published dates and the year boundary are exact calendar-date lookups', async () => {
    const weather = weatherWith();
    const tool = getWeatherTool(async () => weather);

    // First and last fixture dates resolve as published (no off-by-one,
    // no timezone shift: keys are plain YYYY-MM-DD calendar dates).
    expect(await tool.run({ date: '2026-01-01' }, toolContext)).toMatchObject({
      ok: true,
      data: { date: '2026-01-01', holiday: 'Tết Dương lịch' },
    });
    expect(await tool.run({ date: '2027-01-01' }, toolContext)).toMatchObject({
      ok: true,
      data: { date: '2027-01-01', holiday: 'Tết Dương lịch' },
    });

    // Year boundary: 2026-12-31 (no holiday) and 2027-01-01 (holiday) are
    // distinct lookups; a mixed-date prompt names only the holiday.
    const line = holidayContextLine(weather, ['2026-12-31', '2027-01-01']);
    expect(line).toContain('2027-01-01 is a public holiday (Tết Dương lịch)');
    expect(line).not.toContain('2026-12-31 is a public holiday');

    // One day before the first / after the last published date is no-data.
    expect(forecastDay(weather, '2025-12-31')).toEqual({ kind: 'no-data' });
    expect(forecastDay(weather, '2027-01-02')).toEqual({ kind: 'no-data' });
  });

  it('H-04: source failure is NO_DATA in the tool and no notice (never a false no-holiday) in the prompt', async () => {
    const weather = weatherWith();

    // Loader throws (file unreadable / dependency failure).
    const throwing = getWeatherTool(async () => {
      throw new Error('data directory is unreadable');
    });
    const failed = await throwing.run({ date: '2026-12-15' }, toolContext);
    expect(failed).toMatchObject({ ok: false, code: 'NO_DATA' });
    // The failure shape carries no holiday field at all, so a consumer
    // cannot mistake it for a successful holiday:null answer.
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed).not.toHaveProperty('holiday');
      expect(failed).not.toHaveProperty('data');
    }

    // Loader reports unavailable data (null weather).
    const unavailable = getWeatherTool(async () => null);
    expect(
      await unavailable.run({ date: '2026-12-15' }, toolContext),
    ).toMatchObject({ ok: false, code: 'NO_DATA' });

    // Prompt consumer on the same failure: null notice. This is the
    // documented asymmetry — PlanningRunService.holidayLine swallows a
    // loader failure so a hint never fails a run (also PR-4) — while the
    // tool above refuses to fabricate an answer.
    expect(holidayContextLine(null, ['2026-12-15'])).toBeNull();
    expect(weather).not.toBeNull();
  });

  it('H-05: malformed source data is rejected at the buildWeather boundary, not silently read', async () => {
    // A non-string holiday must reject the whole file (buildWeather
    // contract), which downstream becomes null weather -> NO_DATA.
    expect(
      buildWeather({
        days: { '2026-12-15': { holiday: 15, rain: rain24() } },
      }),
    ).toBeNull();
    expect(
      buildWeather({
        days: { '2026-12-15': { holiday: true, rain: rain24() } },
      }),
    ).toBeNull();
    // Missing holiday field (undefined is neither string nor null).
    expect(
      buildWeather({ days: { '2026-12-15': { rain: rain24() } } }),
    ).toBeNull();
    // Impossible calendar date key.
    expect(
      buildWeather({
        days: { '2026-02-30': { holiday: null, rain: rain24() } },
      }),
    ).toBeNull();

    // Downstream of that boundary: null weather is NO_DATA, and a
    // malformed file read through the real loader yields weather:null
    // rather than a partially trusted day set.
    const malformedTool = getWeatherTool(async () =>
      buildWeather({
        days: { '2026-12-15': { holiday: 15, rain: rain24() } },
      }),
    );
    expect(
      await malformedTool.run({ date: '2026-12-15' }, toolContext),
    ).toMatchObject({ ok: false, code: 'NO_DATA' });

    const directory = await mkdtemp(join(tmpdir(), 'atp-t-a4-'));
    try {
      await writeFile(
        join(directory, 'weather.json'),
        JSON.stringify({
          days: { '2026-12-15': { holiday: 15, rain: rain24() } },
        }),
        'utf8',
      );
      await writeFile(
        join(directory, 'travel_time_matrix.json'),
        JSON.stringify({ place_ids: [], minutes: [] }),
        'utf8',
      );

      const loaded = await createReferenceDataLoader(directory)();
      expect(loaded.weather).toBeNull();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe('holiday contract on the tracked frozen file (T-A4)', () => {
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(
      directories
        .splice(0)
        .map((directory) => rm(directory, { recursive: true, force: true })),
    );
  });

  it('H-01b/H-02b/H-03b: data/weather.json publishes 2026-12-14..2026-12-22, all holiday:null in Asia/Ho_Chi_Minh', async () => {
    // Read the actual tracked file through the real loader (no network,
    // no fixture substitution) and pin its established shape.
    const dataDir = defaultReferenceDataDir();
    const { weather } = await createReferenceDataLoader(dataDir)();

    if (!weather) {
      throw new Error('tracked data/weather.json must load');
    }

    const dates = [...weather.days.keys()].sort();
    expect(dates[0]).toBe('2026-12-14');
    expect(dates.at(-1)).toBe('2026-12-22');
    expect(dates).toHaveLength(9);
    for (const date of dates) {
      expect(forecastDay(weather, date)).toMatchObject({
        kind: 'found',
        holiday: null,
      });
    }
    // Just outside the published range is unavailable, not "no holiday".
    expect(forecastDay(weather, '2026-12-13')).toEqual({ kind: 'no-data' });
    expect(forecastDay(weather, '2026-12-23')).toEqual({ kind: 'no-data' });
    expect(holidayContextLine(weather, dates)).toBeNull();
  });

  it('H-04b: a missing weather.json through the real loader is weather:null, and the tool answers NO_DATA', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'atp-t-a4-missing-'));
    directories.push(directory);
    await writeFile(
      join(directory, 'travel_time_matrix.json'),
      JSON.stringify({ place_ids: [], minutes: [] }),
      'utf8',
    );

    const { weather } = await createReferenceDataLoader(directory)();
    expect(weather).toBeNull();

    const tool = getWeatherTool(async () => weather);
    expect(await tool.run({ date: '2026-12-15' }, toolContext)).toMatchObject({
      ok: false,
      code: 'NO_DATA',
    });
  });
});
