/**
 * Reading a draft schedule for display and editing.
 *
 * The helpers are pure and never repair the data: a stop the backend returned
 * is always shown, even when its time cannot be read, so nothing disappears
 * from the itinerary without the user seeing it. They are shared by the page
 * and its client form so both agree on the order, the numbering and the
 * validity of a time.
 */

import type { Schedule, ScheduleStop } from "./api";

/** One stop, with the index its form fields are named after. */
export interface StopView {
  /** The position in the whole schedule; the `-${index}` suffix of the form. */
  readonly index: number;
  /** The 1-based position inside its day, for the reader. */
  readonly position: number;
  readonly stop: ScheduleStop;
}

/** One day of the itinerary, in the order the backend returned it. */
export interface DayView {
  readonly date: string;
  readonly stops: readonly StopView[];
}

/**
 * Every day of a schedule with its stops, in the original order.
 *
 * A day with no stops is kept: dropping it here would hide a broken draft
 * until the save failed. The index runs across the whole schedule, which is
 * what the existing server action reads back from the form.
 */
export function scheduleDays(schedule: Schedule): DayView[] {
  let index = 0;

  return schedule.days.map((day) => {
    const stops = day.stops.map((stop, position) => ({
      index: index++,
      position: position + 1,
      stop,
    }));

    return { date: day.date, stops };
  });
}

/** The `HH:MM` of an ISO 8601 datetime, or `null` when it cannot be read. */
export function clockOf(iso: string): string | null {
  const match = /T(\d{2}):(\d{2})/.exec(iso);

  return match === null ? null : `${match[1]}:${match[2]}`;
}

const WEEKDAYS = [
  "Chủ Nhật",
  "Thứ Hai",
  "Thứ Ba",
  "Thứ Tư",
  "Thứ Năm",
  "Thứ Sáu",
  "Thứ Bảy",
] as const;

/**
 * The Vietnamese weekday of a `YYYY-MM-DD` date, or `null`.
 *
 * The day is read in UTC on purpose: the server and the browser may sit in
 * different time zones, and a local `Date` would make the server render one
 * weekday and the client another.
 */
export function weekdayOf(date: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);

  if (match === null) {
    return null;
  }

  const time = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
  );

  if (Number.isNaN(time)) {
    return null;
  }

  return WEEKDAYS[new Date(time).getUTCDay()] ?? null;
}

/**
 * The structural problems of a schedule, in Vietnamese.
 *
 * It mirrors only what the schedule contract rejects outright: no day, a day
 * without stops, a stop without a place, and times that cannot be read or that
 * do not end after they start.
 */
export function scheduleProblems(schedule: Schedule): string[] {
  return dayProblems(schedule).concat(timeProblems(schedule));
}

/**
 * The problems the edit form cannot fix by itself.
 *
 * A missing place or an empty day has no field on the page, so a page that
 * lets the user edit times blocks on these. A bad time is left out on purpose:
 * it is exactly what the form is there to correct.
 */
export function scheduleBlockers(schedule: Schedule): string[] {
  return dayProblems(schedule);
}

function dayProblems(schedule: Schedule): string[] {
  const problems: string[] = [];

  if (schedule.days.length === 0) {
    return ["Lịch trình chưa có ngày nào."];
  }

  for (const day of schedule.days) {
    if (day.stops.length === 0) {
      problems.push(`Ngày ${day.date} không có điểm dừng nào.`);
      continue;
    }

    for (const [position, stop] of day.stops.entries()) {
      if (stop.placeId.trim() === "") {
        problems.push(
          `Điểm ${position + 1} của ngày ${day.date} thiếu mã địa điểm.`,
        );
      }
    }
  }

  return problems;
}

function timeProblems(schedule: Schedule): string[] {
  const problems: string[] = [];

  for (const day of schedule.days) {
    for (const [position, stop] of day.stops.entries()) {
      const where = `Điểm ${position + 1} của ngày ${day.date}`;
      const start = clockOf(stop.startAt);
      const end = clockOf(stop.endAt);

      if (start === null || end === null) {
        problems.push(`${where} có giờ không đọc được.`);
      } else if (stopTimeProblem(start, end) !== null) {
        problems.push(`${where} kết thúc không sau lúc bắt đầu.`);
      }
    }
  }

  return problems;
}

/** Whether two schedules hold the same days and stops, field by field. */
export function sameSchedule(left: Schedule, right: Schedule): boolean {
  if (left.days.length !== right.days.length) {
    return false;
  }

  return left.days.every((day, dayIndex) => {
    const other = right.days[dayIndex];

    if (other === undefined || day.date !== other.date) {
      return false;
    }

    if (day.stops.length !== other.stops.length) {
      return false;
    }

    return day.stops.every((stop, stopIndex) => {
      const candidate = other.stops[stopIndex];

      return (
        candidate !== undefined &&
        stop.placeId === candidate.placeId &&
        stop.startAt === candidate.startAt &&
        stop.endAt === candidate.endAt &&
        sameItems(stop.selectedItems, candidate.selectedItems)
      );
    });
  });
}

/**
 * Whether two lists of selected menu items are the same.
 *
 * The order is compared as sent: the backend keeps the array it receives, so a
 * reordered list is a different schedule and deserves a new revision.
 */
function sameItems(
  left: ScheduleStop["selectedItems"],
  right: ScheduleStop["selectedItems"],
): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => {
      const other = right[index];

      return (
        other !== undefined &&
        item.itemId === other.itemId &&
        item.quantity === other.quantity &&
        item.memberIds.length === other.memberIds.length &&
        item.memberIds.every(
          (id, memberIndex) => id === other.memberIds[memberIndex],
        )
      );
    })
  );
}

/**
 * One stop of the edit form, or `null` when a field it needs is empty.
 *
 * The times are combined with the day's own date in Vietnam time (`+07:00`),
 * the zone the backend stores. The selected menu items travel unchanged in a
 * hidden field, so pinning a stop or fixing a time never drops what the agent
 * chose.
 */
export function stopFromForm(
  formData: FormData,
  index: number,
): ScheduleStop | null {
  const placeId = String(formData.get(`placeId-${index}`) ?? "");
  const startAt = String(formData.get(`startAt-${index}`) ?? "");
  const endAt = String(formData.get(`endAt-${index}`) ?? "");
  const date = String(formData.get(`date-${index}`) ?? "");
  const items = String(formData.get(`items-${index}`) ?? "");

  if (placeId === "" || date === "" || startAt === "" || endAt === "") {
    return null;
  }

  let selectedItems: ScheduleStop["selectedItems"] = [];

  try {
    selectedItems = JSON.parse(items) as ScheduleStop["selectedItems"];
  } catch {
    selectedItems = [];
  }

  return {
    placeId,
    startAt: `${date}T${startAt}:00+07:00`,
    endAt: `${date}T${endAt}:00+07:00`,
    selectedItems,
  };
}

/**
 * The schedule a form submits, grouped by day.
 *
 * It is the one reading of the edit forms: the server action builds the
 * revision from it, and the review form fingerprints the same value to tell a
 * retry of one save intent from a new intent after an edit. A stop the form
 * cannot read is skipped here, and reported separately before anything is
 * sent.
 */
export function scheduleFromForm(formData: FormData): Schedule {
  const days = new Map<string, ScheduleStop[]>();
  const count = Number(formData.get("stopCount") ?? 0);

  for (let index = 0; index < count; index += 1) {
    if (formData.get(`keep-${index}`) === null) {
      continue;
    }

    const stop = stopFromForm(formData, index);
    const date = String(formData.get(`date-${index}`) ?? "");

    if (stop === null) {
      continue;
    }

    const stops = days.get(date) ?? [];

    stops.push(stop);
    days.set(date, stops);
  }

  return {
    days: [...days.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([date, stops]) => ({ date, stops })),
  };
}

/** A `HH:MM` clock value the API accepts, `00:00` to `23:59`. */
export function isClock(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

/**
 * The Vietnamese problem of a stop's edited times, or `null`.
 *
 * The backend requires an ISO datetime for both ends and `endAt` strictly
 * after `startAt`; both are built on the day's own date, so the comparison is
 * done on the clock values. A stop that crosses midnight is therefore
 * reported here rather than sent and rejected.
 */
export function stopTimeProblem(startAt: string, endAt: string): string | null {
  if (!isClock(startAt) || !isClock(endAt)) {
    return "Nhập giờ bắt đầu và kết thúc.";
  }

  if (endAt <= startAt) {
    return "Giờ kết thúc phải sau giờ bắt đầu (cùng ngày).";
  }

  return null;
}
