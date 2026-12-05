/**
 * Opening hours domain logic.
 *
 * Timezone assumption
 * -------------------
 * Every weekday and time handled here is **local Vietnam time**
 * (`Asia/Ho_Chi_Minh`, UTC+7, no daylight saving). The dataset stores opening
 * hours in Vietnam time, and search input is interpreted in the same zone.
 *
 * The domain function is deliberately timezone-free: it only manipulates
 * minutes-of-day integers. No date library is required and no implicit
 * conversion to UTC can happen, which is exactly the bug this milestone has
 * to avoid.
 *
 * Interval convention
 * -------------------
 * The opening instant is **inclusive**, the closing instant is **exclusive**.
 * A period `["10:00", "17:00"]` is open at 10:00 and closed at 17:00.
 *
 * A closing time greater than `24:00` means the period continues into the next
 * calendar day. `["10:00", "25:00"]` closes at 01:00 on the following day, so
 * the period covers `[10:00, 1440)` on its own weekday and `[0, 60)` on the
 * next weekday.
 */

/** The seven weekdays, in ISO order: Monday first. */
export const WEEKDAYS = [
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
] as const;

export type Weekday = (typeof WEEKDAYS)[number];

/** A single opening period, expressed in minutes from midnight. */
export interface OpeningPeriod {
  /** Inclusive start, in minutes from midnight of the period's own weekday. */
  readonly startMinute: number;
  /** Exclusive end, in minutes from midnight. May exceed 1440 for overnight periods. */
  readonly endMinute: number;
}

/** The opening hours of a place: one list of periods per weekday. */
export type OpeningHours = Readonly<Record<Weekday, readonly OpeningPeriod[]>>;

/** The largest minute-of-day value: midnight at the end of a calendar day. */
export const MINUTES_PER_DAY = 1440;

/** The largest closing time the dataset uses (`26:00` = 02:00 the next day). */
const MAX_END_MINUTE = 26 * 60;

/**
 * Maps a weekday key to its ISO weekday number (0 = Monday .. 6 = Sunday).
 */
export function weekdayToNumber(weekday: string): number | null {
  const index = WEEKDAYS.indexOf(weekday as Weekday);

  return index === -1 ? null : index;
}

/**
 * Maps an ISO weekday number back to its weekday key.
 */
export function numberToWeekday(weekday: number): Weekday | null {
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
    return null;
  }

  return WEEKDAYS[weekday];
}

/**
 * Parses a `HH:MM` clock time into minutes from midnight.
 *
 * Accepts `24:00` (end of day) and up to `26:00` (used by overnight periods).
 * Returns `null` for anything that is not a well formed clock time.
 */
export function parseClockTime(value: string): number | null {
  if (typeof value !== 'string') {
    return null;
  }

  const match = /^(\d{2}):(\d{2})$/.exec(value);

  if (!match) {
    return null;
  }

  const hours = Number(match[1]);
  const minutes = Number(match[2]);

  if (hours > 26 || minutes > 59) {
    return null;
  }

  const total = hours * 60 + minutes;

  if (total > MAX_END_MINUTE) {
    return null;
  }

  return total;
}

/**
 * Parses a `HH:MM` clock time into minutes from midnight, rejecting anything
 * that is not strictly before the next midnight.
 *
 * Used for the *start* of a period, where a value above `24:00` is meaningless.
 */
export function parseStartTime(value: string): number | null {
  const total = parseClockTime(value);

  if (total === null || total >= MINUTES_PER_DAY) {
    return null;
  }

  return total;
}

/**
 * Parses a `HH:MM` clock time into minutes from midnight for the *end* of a
 * period, rejecting anything that is not strictly after the previous midnight.
 */
export function parseEndTime(value: string): number | null {
  const total = parseClockTime(value);

  if (total === null || total <= 0) {
    return null;
  }

  return total;
}

/**
 * Builds an {@link OpeningHours} structure from the raw dataset representation
 * (`{ mon: [["10:00", "17:00"]], ... }`).
 *
 * Returns `null` when the structure is not usable: a missing weekday, a
 * malformed time, or a period whose end is not after its start. Missing data is
 * never replaced by a default.
 */
export function buildOpeningHours(raw: unknown): OpeningHours | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }

  const source = raw as Record<string, unknown>;
  const result = {} as Record<Weekday, OpeningPeriod[]>;

  for (const weekday of WEEKDAYS) {
    const periods = source[weekday];

    if (!Array.isArray(periods)) {
      return null;
    }

    const parsed: OpeningPeriod[] = [];

    for (const period of periods) {
      if (
        !Array.isArray(period) ||
        period.length !== 2 ||
        typeof period[0] !== 'string' ||
        typeof period[1] !== 'string'
      ) {
        return null;
      }

      const startMinute = parseStartTime(period[0]);
      const endMinute = parseEndTime(period[1]);

      if (
        startMinute === null ||
        endMinute === null ||
        startMinute >= endMinute
      ) {
        return null;
      }

      parsed.push({ startMinute, endMinute });
    }

    result[weekday] = parsed;
  }

  return result;
}

/**
 * Returns the periods of the given weekday, sorted by start time.
 */
function periodsFor(
  hours: OpeningHours,
  weekday: number,
): readonly OpeningPeriod[] {
  const key = numberToWeekday(weekday);

  if (key === null) {
    return [];
  }

  const periods = hours[key] ?? [];

  return [...periods].sort(
    (left, right) => left.startMinute - right.startMinute,
  );
}

/**
 * Decides whether a place is open at a given weekday and local time.
 *
 * The check covers three windows:
 *
 * 1. The periods declared for the selected weekday, clipped to that day.
 * 2. The periods of the **previous** weekday that continue past midnight,
 *    clipped to `[0, end - 1440)` of the selected day.
 * 3. Nothing else. A place is closed otherwise.
 *
 * Because step 2 looks at the previous weekday, an overnight period that
 * started on Sunday is honoured on Monday, and a Tuesday that is itself closed
 * can still be "open" at 00:30 because Monday's period runs until 01:00.
 *
 * @param hours     The place opening hours.
 * @param weekday   ISO weekday number, 0 = Monday .. 6 = Sunday.
 * @param minute    Local time of day, in minutes from midnight (0..1439).
 */
export function isOpenAt(
  hours: OpeningHours,
  weekday: number,
  minute: number,
): boolean {
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
    return false;
  }

  if (!Number.isInteger(minute) || minute < 0 || minute >= MINUTES_PER_DAY) {
    return false;
  }

  // 1. Periods that start on the selected weekday.
  for (const period of periodsFor(hours, weekday)) {
    const effectiveEnd = Math.min(period.endMinute, MINUTES_PER_DAY);

    if (minute >= period.startMinute && minute < effectiveEnd) {
      return true;
    }
  }

  // 2. Overnight periods that started on the previous weekday.
  const previousWeekday = (weekday + 6) % 7;

  for (const period of periodsFor(hours, previousWeekday)) {
    if (period.endMinute <= MINUTES_PER_DAY) {
      continue;
    }

    if (minute < period.endMinute - MINUTES_PER_DAY) {
      return true;
    }
  }

  return false;
}

/**
 * A pair of overlapping opening periods on the same weekday.
 */
export interface OverlappingPeriods {
  /** The weekday the two periods are declared on. */
  readonly weekday: Weekday;
  /** The first period, as a `[start, end]` pair of clock times. */
  readonly first: readonly [string, string];
  /** The second period, as a `[start, end]` pair of clock times. */
  readonly second: readonly [string, string];
}

/**
 * Formats a minute of the day as a `HH:MM` clock time.
 *
 * A minute beyond 1440 keeps its two-digit hour, so an overnight end such as
 * `25:00` stays readable.
 */
function formatMinute(minute: number): string {
  const hours = Math.floor(minute / 60);
  const minutes = minute % 60;

  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/**
 * Finds the pairs of opening periods that overlap on the same weekday.
 *
 * The shared dataset requires that the periods of one day do not overlap:
 * *"Các khung trong một ngày không chồng nhau"* (the README of the shared
 * dataset). Two periods overlap when the second one starts before the first
 * one ends. A period that starts exactly when the previous one ends is
 * **adjacent**, not overlapping, because the closing instant is exclusive.
 *
 * Only the periods of the *same* weekday are compared. An overnight period
 * that continues into the next day does not overlap a period of that next day:
 * the overnight period belongs to the day it starts on.
 *
 * @returns The overlapping pairs, or an empty array when the schedule is
 *          free of overlaps.
 */
export function findOverlappingPeriods(
  hours: OpeningHours,
): OverlappingPeriods[] {
  const overlaps: OverlappingPeriods[] = [];

  for (const weekday of WEEKDAYS) {
    const periods = periodsFor(hours, WEEKDAYS.indexOf(weekday));

    for (let first = 0; first < periods.length; first += 1) {
      for (let second = first + 1; second < periods.length; second += 1) {
        const left = periods[first]!;
        const right = periods[second]!;

        // The periods are sorted by start time, so the overlap can only occur
        // when the later period starts before the earlier one ends.
        if (right.startMinute < left.endMinute) {
          overlaps.push({
            weekday,
            first: [
              formatMinute(left.startMinute),
              formatMinute(left.endMinute),
            ] as const,
            second: [
              formatMinute(right.startMinute),
              formatMinute(right.endMinute),
            ] as const,
          });
        }
      }
    }
  }

  return overlaps;
}

/**
 * Returns the next closing instant of a place, expressed as an absolute
 * minute count from the start of the selected weekday.
 *
 * Used to render the opening status of a search result. Returns `null` when
 * the place is closed at the requested time.
 */
export function findNextClosing(
  hours: OpeningHours,
  weekday: number,
  minute: number,
): number | null {
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
    return null;
  }

  if (!Number.isInteger(minute) || minute < 0 || minute >= MINUTES_PER_DAY) {
    return null;
  }

  const candidates: number[] = [];

  for (const period of periodsFor(hours, weekday)) {
    const effectiveEnd = Math.min(period.endMinute, MINUTES_PER_DAY);

    if (minute >= period.startMinute && minute < effectiveEnd) {
      candidates.push(effectiveEnd);
    }
  }

  for (const period of periodsFor(hours, (weekday + 6) % 7)) {
    if (period.endMinute <= MINUTES_PER_DAY) {
      continue;
    }

    const closingMinute = period.endMinute - MINUTES_PER_DAY;

    if (minute < closingMinute) {
      candidates.push(closingMinute);
    }
  }

  if (candidates.length === 0) {
    return null;
  }

  return Math.min(...candidates);
}
