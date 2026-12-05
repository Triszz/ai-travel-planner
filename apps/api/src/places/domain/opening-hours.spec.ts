import { describe, expect, it } from 'vitest';

import {
  buildOpeningHours,
  findNextClosing,
  findOverlappingPeriods,
  isOpenAt,
  numberToWeekday,
  parseClockTime,
  weekdayToNumber,
} from './opening-hours.js';

/** Monday = 0 .. Sunday = 6. */
const MON = 0;
const TUE = 1;
const SUN = 6;

const ALL_WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

/**
 * Builds a complete opening hours fixture. Weekdays that the test does not
 * mention are closed, which is what a real record with a single period looks
 * like once every weekday key is present.
 */
function hours(
  raw: Record<string, string[][]>,
): NonNullable<ReturnType<typeof buildOpeningHours>> {
  const complete: Record<string, string[][]> = {};

  for (const weekday of ALL_WEEKDAYS) {
    complete[weekday] = raw[weekday] ?? [];
  }

  const built = buildOpeningHours(complete);

  if (built === null) {
    throw new Error('fixture is not a valid opening hours structure');
  }

  return built;
}

describe('weekday helpers', () => {
  it('maps weekday keys to ISO weekday numbers', () => {
    expect(weekdayToNumber('mon')).toBe(MON);
    expect(weekdayToNumber('sun')).toBe(SUN);
  });

  it('returns null for an unknown weekday key', () => {
    expect(weekdayToNumber('funday')).toBeNull();
    expect(weekdayToNumber('')).toBeNull();
  });

  it('maps ISO weekday numbers back to weekday keys', () => {
    expect(numberToWeekday(MON)).toBe('mon');
    expect(numberToWeekday(SUN)).toBe('sun');
  });

  it('returns null for an out-of-range weekday number', () => {
    expect(numberToWeekday(-1)).toBeNull();
    expect(numberToWeekday(7)).toBeNull();
    expect(numberToWeekday(1.5)).toBeNull();
  });
});

describe('parseClockTime', () => {
  it('parses a normal clock time', () => {
    expect(parseClockTime('00:00')).toBe(0);
    expect(parseClockTime('09:30')).toBe(570);
    expect(parseClockTime('23:59')).toBe(1439);
  });

  it('parses end-of-day and overnight clock times', () => {
    expect(parseClockTime('24:00')).toBe(1440);
    expect(parseClockTime('25:00')).toBe(1500);
    expect(parseClockTime('26:00')).toBe(1560);
  });

  it('rejects malformed clock times', () => {
    expect(parseClockTime('9:00')).toBeNull();
    expect(parseClockTime('09:60')).toBeNull();
    expect(parseClockTime('27:00')).toBeNull();
    expect(parseClockTime('26:30')).toBeNull();
    expect(parseClockTime('0900')).toBeNull();
    expect(parseClockTime('nine')).toBeNull();
  });

  it('accepts an overnight end between 24:00 and 26:00', () => {
    // `24:30` means 00:30 of the following day, which is a valid overnight end.
    expect(parseClockTime('24:30')).toBe(1470);
  });
});

describe('buildOpeningHours', () => {
  it('builds a valid structure', () => {
    const built = hours({ mon: [['10:00', '17:00']] });

    expect(built.mon).toEqual([{ startMinute: 600, endMinute: 1020 }]);
  });

  it('keeps an empty array as a closed weekday', () => {
    const built = hours({ tue: [] });

    expect(built.tue).toEqual([]);
  });

  it('keeps an overnight end beyond 24:00', () => {
    const built = hours({ mon: [['10:00', '25:00']] });

    expect(built.mon).toEqual([{ startMinute: 600, endMinute: 1500 }]);
  });

  it('rejects a structure with a missing weekday', () => {
    expect(buildOpeningHours({ mon: [['10:00', '17:00']] })).toBeNull();
  });

  it('rejects a malformed period', () => {
    expect(
      buildOpeningHours({
        mon: [['10:00', '17:00']],
        tue: [],
        wed: [],
        thu: [],
        fri: [],
        sat: [],
        sun: [['25:00', '10:00']],
      }),
    ).toBeNull();
  });

  it('rejects a non-object input', () => {
    expect(buildOpeningHours(null)).toBeNull();
    expect(buildOpeningHours([])).toBeNull();
    expect(buildOpeningHours('mon')).toBeNull();
  });
});

describe('findOverlappingPeriods', () => {
  it('finds no overlap in a schedule with a single period', () => {
    expect(
      findOverlappingPeriods(hours({ mon: [['10:00', '17:00']] })),
    ).toEqual([]);
  });

  it('finds no overlap in a schedule with a midday break', () => {
    const schedule = hours({
      mon: [
        ['06:00', '11:00'],
        ['14:00', '20:00'],
      ],
    });

    expect(findOverlappingPeriods(schedule)).toEqual([]);
  });

  it('accepts adjacent periods that touch but do not overlap', () => {
    // The closing instant of one period is exclusive, so `11:00` closing and
    // `11:00` opening are adjacent, not overlapping.
    const schedule = hours({
      mon: [
        ['06:00', '11:00'],
        ['11:00', '15:00'],
      ],
    });

    expect(findOverlappingPeriods(schedule)).toEqual([]);
  });

  it('finds an overlap between two periods of the same weekday', () => {
    const schedule = hours({
      mon: [
        ['06:00', '12:00'],
        ['10:00', '15:00'],
      ],
    });

    expect(findOverlappingPeriods(schedule)).toEqual([
      { weekday: 'mon', first: ['06:00', '12:00'], second: ['10:00', '15:00'] },
    ]);
  });

  it('finds an overlap between two periods that are not adjacent in the list', () => {
    const schedule = hours({
      mon: [
        ['06:00', '12:00'],
        ['09:00', '10:00'],
        ['20:00', '22:00'],
      ],
    });

    expect(findOverlappingPeriods(schedule)).toEqual([
      { weekday: 'mon', first: ['06:00', '12:00'], second: ['09:00', '10:00'] },
    ]);
  });

  it('reports no overlap between the periods of different weekdays', () => {
    const schedule = hours({
      mon: [['06:00', '12:00']],
      tue: [['10:00', '15:00']],
    });

    expect(findOverlappingPeriods(schedule)).toEqual([]);
  });

  it('does not treat an overnight period as overlapping the next weekday', () => {
    // Monday runs until 01:00. Tuesday starting at 08:00 is a different day.
    const schedule = hours({
      mon: [['10:00', '25:00']],
      tue: [['08:00', '12:00']],
    });

    expect(findOverlappingPeriods(schedule)).toEqual([]);
  });

  it('finds an overlap between an overnight period and a following period of the same day', () => {
    const schedule = hours({
      mon: [
        ['17:00', '26:00'],
        ['20:00', '22:00'],
      ],
    });

    expect(findOverlappingPeriods(schedule)).toEqual([
      { weekday: 'mon', first: ['17:00', '26:00'], second: ['20:00', '22:00'] },
    ]);
  });
});

describe('isOpenAt', () => {
  it('opens inside a single opening period', () => {
    const schedule = hours({ mon: [['10:00', '17:00']] });

    expect(isOpenAt(schedule, MON, 10 * 60)).toBe(true);
    expect(isOpenAt(schedule, MON, 12 * 60 + 30)).toBe(true);
    expect(isOpenAt(schedule, MON, 16 * 60 + 59)).toBe(true);
  });

  it('is closed before opening and after closing', () => {
    const schedule = hours({ mon: [['10:00', '17:00']] });

    expect(isOpenAt(schedule, MON, 9 * 60 + 59)).toBe(false);
    expect(isOpenAt(schedule, MON, 17 * 60)).toBe(false);
  });

  it('treats the opening instant as inclusive and the closing instant as exclusive', () => {
    const schedule = hours({ mon: [['10:00', '17:00']] });

    expect(isOpenAt(schedule, MON, 10 * 60)).toBe(true);
    expect(isOpenAt(schedule, MON, 17 * 60)).toBe(false);
  });

  it('honours multiple periods separated by a midday break', () => {
    const schedule = hours({
      mon: [
        ['06:00', '11:00'],
        ['14:00', '20:00'],
      ],
    });

    expect(isOpenAt(schedule, MON, 6 * 60)).toBe(true);
    expect(isOpenAt(schedule, MON, 10 * 60 + 59)).toBe(true);
    expect(isOpenAt(schedule, MON, 11 * 60)).toBe(false);
    expect(isOpenAt(schedule, MON, 13 * 60 + 59)).toBe(false);
    expect(isOpenAt(schedule, MON, 14 * 60)).toBe(true);
    expect(isOpenAt(schedule, MON, 19 * 60 + 59)).toBe(true);
    expect(isOpenAt(schedule, MON, 20 * 60)).toBe(false);
  });

  it('is closed on a weekday with an empty period list', () => {
    const schedule = hours({ tue: [] });

    expect(isOpenAt(schedule, TUE, 12 * 60)).toBe(false);
    expect(isOpenAt(schedule, TUE, 0)).toBe(false);
    expect(isOpenAt(schedule, TUE, 23 * 60 + 59)).toBe(false);
  });

  it('supports an all-day opening period', () => {
    const schedule = hours({ mon: [['00:00', '24:00']] });

    expect(isOpenAt(schedule, MON, 0)).toBe(true);
    expect(isOpenAt(schedule, MON, 12 * 60)).toBe(true);
    expect(isOpenAt(schedule, MON, 23 * 60 + 59)).toBe(true);
  });

  it('keeps an overnight period open past midnight on its own weekday', () => {
    const schedule = hours({ mon: [['10:00', '25:00']] });

    expect(isOpenAt(schedule, MON, 23 * 60 + 30)).toBe(true);
    expect(isOpenAt(schedule, MON, 24 * 60 - 1)).toBe(true);
  });

  it('continues an overnight period into the next weekday', () => {
    const schedule = hours({ mon: [['10:00', '25:00']] });

    expect(isOpenAt(schedule, TUE, 0)).toBe(true);
    expect(isOpenAt(schedule, TUE, 30)).toBe(true);
  });

  it('closes an overnight period at its exclusive closing instant', () => {
    const schedule = hours({ mon: [['10:00', '25:00']] });

    expect(isOpenAt(schedule, TUE, 60)).toBe(false);
    expect(isOpenAt(schedule, TUE, 61)).toBe(false);
  });

  it('opens a closed weekday at midnight when the previous weekday runs past midnight', () => {
    const schedule = hours({ mon: [['10:00', '25:00']], tue: [] });

    expect(isOpenAt(schedule, TUE, 30)).toBe(true);
    expect(isOpenAt(schedule, TUE, 60)).toBe(false);
  });

  it('continues an overnight period across the end of the week, Sunday into Monday', () => {
    const schedule = hours({ sun: [['14:00', '26:00']] });

    expect(isOpenAt(schedule, SUN, 23 * 60 + 59)).toBe(true);
    expect(isOpenAt(schedule, MON, 60)).toBe(true);
    expect(isOpenAt(schedule, MON, 120)).toBe(false);
  });

  it('handles several periods on one day where one of them crosses midnight', () => {
    const schedule = hours({
      mon: [
        ['08:00', '12:00'],
        ['17:00', '26:00'],
      ],
    });

    expect(isOpenAt(schedule, MON, 9 * 60)).toBe(true);
    expect(isOpenAt(schedule, MON, 12 * 60)).toBe(false);
    expect(isOpenAt(schedule, MON, 18 * 60)).toBe(true);
    expect(isOpenAt(schedule, MON, 23 * 60 + 30)).toBe(true);
    expect(isOpenAt(schedule, TUE, 60)).toBe(true);
    expect(isOpenAt(schedule, TUE, 120)).toBe(false);
  });

  it('rejects an invalid weekday', () => {
    const schedule = hours({ mon: [['10:00', '17:00']] });

    expect(isOpenAt(schedule, -1, 600)).toBe(false);
    expect(isOpenAt(schedule, 7, 600)).toBe(false);
    expect(isOpenAt(schedule, 1.5, 600)).toBe(false);
    expect(isOpenAt(schedule, Number.NaN, 600)).toBe(false);
  });

  it('rejects an invalid time', () => {
    const schedule = hours({ mon: [['10:00', '17:00']] });

    expect(isOpenAt(schedule, MON, -1)).toBe(false);
    expect(isOpenAt(schedule, MON, 1440)).toBe(false);
    expect(isOpenAt(schedule, MON, 1500)).toBe(false);
    expect(isOpenAt(schedule, MON, 12.5)).toBe(false);
    expect(isOpenAt(schedule, MON, Number.NaN)).toBe(false);
  });
});

describe('findNextClosing', () => {
  it('returns the closing minute of the current period', () => {
    const schedule = hours({ mon: [['10:00', '17:00']] });

    expect(findNextClosing(schedule, MON, 12 * 60)).toBe(17 * 60);
  });

  it('returns the closing minute of an overnight continuation', () => {
    const schedule = hours({ mon: [['10:00', '25:00']] });

    expect(findNextClosing(schedule, TUE, 30)).toBe(60);
  });

  it('returns null when the place is closed', () => {
    const schedule = hours({ mon: [['10:00', '17:00']] });

    expect(findNextClosing(schedule, MON, 18 * 60)).toBeNull();
  });
});
