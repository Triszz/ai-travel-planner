import { describe, expect, it } from 'vitest';

import { buildWeather } from './weather.js';
import { holidayContextLine } from './holiday-context.js';

/**
 * HO-1..HO-5: the holiday context is grounded in the published weather file,
 * and absent whenever the data cannot prove a holiday.
 */

const weather = buildWeather({
  days: {
    '2026-12-14': { holiday: null, rain: Array<number | null>(24).fill(0) },
    '2026-12-15': {
      holiday: 'Ngày Giải phóng miền Nam',
      rain: Array<number | null>(24).fill(0),
    },
  },
})!;

describe('holidayContextLine', () => {
  it('HO-1: a known holiday is named with its date', () => {
    const line = holidayContextLine(weather, ['2026-12-15']);

    expect(line).toContain('2026-12-15 is a public holiday');
    expect(line).toContain('Ngày Giải phóng miền Nam');
  });

  it('HO-2: an ordinary day adds nothing to the prompt', () => {
    expect(holidayContextLine(weather, ['2026-12-14'])).toBeNull();
  });

  it('HO-3: an unknown date is not read as a holiday', () => {
    expect(holidayContextLine(weather, ['2027-01-01'])).toBeNull();
  });

  it('HO-4: a missing weather file preserves normal planning', () => {
    expect(holidayContextLine(null, ['2026-12-15'])).toBeNull();
  });

  it('HO-5: it never claims a place is closed, only that hours must be checked', () => {
    const line = holidayContextLine(weather, ['2026-12-15'])!;

    expect(line).toContain('check each place');
    expect(line).toContain('Do not assume a place is closed');
    expect(line).not.toMatch(/all (businesses|places) are closed/i);
  });

  it('HO-6: several requested dates name only the holidays among them', () => {
    const line = holidayContextLine(weather, [
      '2026-12-14',
      '2026-12-15',
      '2026-12-15',
    ]) as string;

    expect(line.match(/is a public holiday/g)).toHaveLength(1);
    expect(line).not.toContain('2026-12-14');
  });
});
