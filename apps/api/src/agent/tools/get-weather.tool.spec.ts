import { describe, expect, it } from 'vitest';

import { buildWeather } from '../domain/weather.js';
import { getWeatherTool } from './get-weather.tool.js';

function day(values: (number | null)[]): (number | null)[] {
  return Array.from({ length: 24 }, (_, hour) =>
    hour < values.length ? values[hour]! : 0,
  );
}

const weather = buildWeather({
  days: {
    '2026-12-14': { holiday: null, rain: day([0, 5, 60]) },
    '2026-12-15': { holiday: 'Public holiday', rain: day([10, null]) },
  },
});

const context = { userId: 'u1', groupId: null };

function tool(): ReturnType<typeof getWeatherTool> {
  if (!weather) {
    throw new Error('fixture must build');
  }

  return getWeatherTool(async () => weather);
}

describe('get_weather', () => {
  it('WT-01: returns the whole day with its holiday field', async () => {
    const result = await tool().run({ date: '2026-12-14' }, context);

    expect(result.ok).toBe(true);
    expect(result.ok && result.data).toMatchObject({
      date: '2026-12-14',
      holiday: null,
    });

    if (result.ok && 'rain' in result.data) {
      expect(result.data.rain).toHaveLength(24);
    } else {
      throw new Error('the whole-day form must carry rain');
    }
  });

  it('WT-02: a public holiday is returned as data', async () => {
    expect(await tool().run({ date: '2026-12-15' }, context)).toMatchObject({
      ok: true,
      data: { holiday: 'Public holiday' },
    });
  });

  it('WT-03: an hour returns that hour only', async () => {
    expect(await tool().run({ date: '2026-12-14', hour: 2 }, context)).toEqual({
      ok: true,
      data: { date: '2026-12-14', hour: 2, rainPercent: 60, holiday: null },
    });
  });

  it('WT-04: a missing date is NO_DATA', async () => {
    expect(await tool().run({ date: '2026-12-31' }, context)).toMatchObject({
      ok: false,
      code: 'NO_DATA',
    });
  });

  it('WT-05: a null rain probability is NO_DATA, never 0', async () => {
    expect(
      await tool().run({ date: '2026-12-15', hour: 1 }, context),
    ).toMatchObject({ ok: false, code: 'NO_DATA' });
  });

  it('WT-06: rejects a bad date, an out-of-range hour and identity arguments', () => {
    expect(tool().parse({ date: '14-12-2026' })).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
    expect(tool().parse({ date: '2026-12-14', hour: 24 })).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
    expect(tool().parse({ date: '2026-12-14', userId: 'u2' })).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
  });

  it('WT-07: a malformed source is NO_DATA, never safe weather', async () => {
    expect(
      await getWeatherTool(async () => null).run(
        { date: '2026-12-14' },
        context,
      ),
    ).toMatchObject({ ok: false, code: 'NO_DATA' });
  });
});
