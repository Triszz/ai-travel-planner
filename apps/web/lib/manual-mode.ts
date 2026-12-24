/**
 * Manual Mode: building a schedule by hand, with the same rules as the agent.
 *
 * The backend already owns the decisions. A hand-built schedule is an ordinary
 * draft: `POST /plans` stores it, `PATCH` replaces it, and Save runs the same
 * `DefaultPlanValidator` and budget calculator on it as on any agent draft.
 * So nothing here decides whether a plan is valid, and nothing here computes a
 * price. These helpers only do what a form must do:
 *
 * - assemble a schedule from what the user picked,
 * - report the structural mistakes the schedule contract rejects outright,
 *   so a request that cannot succeed is not sent,
 * - and turn the backend's violations into Vietnamese.
 *
 * Client checks never replace the backend's: the Save endpoint validates the
 * exact revision again, and its answer is the only one that publishes.
 */

import type { Schedule, ScheduleStop } from "./api";

/** One place the user can add, as the picker shows it. */
export interface PickablePlace {
  readonly id: string;
  readonly name: string;
  readonly categoryVi: string;
  readonly district: string;
  readonly priceLevel: number;
  readonly typicalDurationMin: number;
  readonly ticketPriceVnd: number;
}

/** One menu item of a place, with the price the backend already has. */
export interface PickableItem {
  readonly itemId: string;
  readonly name: string;
  readonly priceVnd: number;
}

/** A stop the user added, before it becomes part of a schedule. */
export interface ManualStop {
  /** Stable local id for React keys and edits; never sent to the backend. */
  readonly key: string;
  readonly placeId: string;
  readonly placeName: string;
  /** `HH:MM`, Vietnam time, combined with the day's date on submit. */
  readonly start: string;
  readonly end: string;
  readonly items: readonly {
    readonly itemId: string;
    readonly quantity: number;
    readonly memberIds: readonly string[];
  }[];
}

/** One day of the manual schedule. */
export interface ManualDay {
  readonly date: string;
  readonly stops: readonly ManualStop[];
}

/**
 * Moves one stop to a position, for both the arrow buttons and drag-and-drop.
 *
 * The two controls share this one function, so they cannot produce different
 * orders. It returns the same array when the move is a no-op or the input is
 * invalid (unknown key, non-integer or out-of-range position, drop on itself),
 * and otherwise a new array with the same stops, each exactly once.
 */
export function moveStopTo(
  stops: readonly ManualStop[],
  fromKey: string,
  toIndex: number,
): readonly ManualStop[] {
  const from = stops.findIndex((stop) => stop.key === fromKey);

  if (from === -1 || !Number.isInteger(toIndex) || toIndex < 0) {
    return stops;
  }

  const to = Math.min(toIndex, stops.length - 1);

  if (to === from) {
    return stops;
  }

  const next = [...stops];
  const [moved] = next.splice(from, 1);

  if (moved === undefined) {
    return stops;
  }

  next.splice(to, 0, moved);

  return next.length === stops.length ? next : stops;
}

/** A `HH:MM` clock value, `00:00` to `23:59`. */
export function isClock(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

/** `HH:MM` plus minutes, as `HH:MM`, clamped to the same day. */
export function addMinutes(clock: string, minutes: number): string {
  const [hour, minute] = clock.split(":").map(Number);

  if (hour === undefined || minute === undefined) {
    return clock;
  }

  const total = Math.min(hour * 60 + minute + minutes, 23 * 60 + 59);

  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(
    total % 60,
  ).padStart(2, "0")}`;
}

/**
 * Why one stop cannot be sent, in Vietnamese, or `null`.
 *
 * It mirrors exactly the structural rules of `parseSchedule` in the backend
 * (`apps/api/src/plans/domain/schedule.ts`): both times must be clock values,
 * the end must be after the start, and every selected item needs at least one
 * member to be charged to. A business rule (opening hours, travel time, rain,
 * budget) is deliberately absent: only the backend can judge those, and it
 * does, at Save.
 */
export function stopProblem(stop: ManualStop): string | null {
  if (!isClock(stop.start) || !isClock(stop.end)) {
    return "Nhập giờ bắt đầu và kết thúc.";
  }

  if (stop.end <= stop.start) {
    return "Giờ kết thúc phải sau giờ bắt đầu (cùng ngày).";
  }

  for (const item of stop.items) {
    if (item.memberIds.length === 0) {
      return "Mỗi mục đã chọn phải có ít nhất một thành viên trả tiền.";
    }
  }

  return null;
}

/**
 * The active members who may pay in one group, or none for an unknown group.
 *
 * The planner loads members for every group it offers, so choosing a group in
 * the form can never leave the payer list empty (or belonging to another
 * group) while the schedule itself is built for the chosen one.
 */
export function membersForGroup<Member extends { readonly id: string }>(
  membersByGroup: Readonly<Record<string, readonly Member[]>>,
  groupId: string,
): readonly Member[] {
  return membersByGroup[groupId] ?? [];
}

/**
 * Drops payers who are not members of the newly chosen group.
 *
 * A payer copied from the previous group must not survive a group change:
 * the backend would reject it as not active in the new group, and the user
 * would only learn that at Save. Pruning here surfaces the empty payer
 * immediately (see `stopProblem`) so it can be re-picked.
 */
export function pruneStalePayers(
  days: readonly ManualDay[],
  validMemberIds: ReadonlySet<string>,
): ManualDay[] {
  return days.map((day) => ({
    ...day,
    stops: day.stops.map((stop) => ({
      ...stop,
      items: stop.items.map((item) => ({
        ...item,
        memberIds: item.memberIds.filter((id) => validMemberIds.has(id)),
      })),
    })),
  }));
}

/**
 * Problems for payers who are not active members of the chosen group.
 *
 * The client form only ever offers valid members, but the server action is
 * reachable by a direct POST, so it re-checks the submitted schedule against
 * the group's real membership before anything is stored. Empty is fine here:
 * `manualProblems` already reports an item with no payer at all.
 */
export function unknownPayerProblems(
  days: readonly ManualDay[],
  validMemberIds: ReadonlySet<string>,
): string[] {
  const problems: string[] = [];

  for (const day of days) {
    for (const [position, stop] of day.stops.entries()) {
      for (const item of stop.items) {
        if (item.memberIds.some((id) => !validMemberIds.has(id))) {
          problems.push(
            `${stop.placeName} (${position + 1} của ${day.date}): người trả không thuộc nhóm đã chọn.`,
          );
        }
      }
    }
  }

  return problems;
}

/** Every problem of the draft schedule, in Vietnamese. Empty when sendable. */
export function manualProblems(days: readonly ManualDay[]): string[] {
  const problems: string[] = [];

  if (days.length === 0) {
    return ["Thêm ít nhất một ngày có điểm dừng."];
  }

  for (const day of days) {
    if (day.stops.length === 0) {
      problems.push(`Ngày ${day.date} không có điểm dừng nào.`);
    }

    for (const [position, stop] of day.stops.entries()) {
      const problem = stopProblem(stop);

      if (problem !== null) {
        problems.push(
          `${stop.placeName} (${position + 1} của ${day.date}): ${problem}`,
        );
      }
    }
  }

  return problems;
}

/**
 * The schedule the draft endpoints receive.
 *
 * Times become ISO datetimes in Vietnam time (`+07:00`), the zone the backend
 * stores, exactly like the existing edit forms. Days are sorted by date and
 * stops keep the order the user arranged them in, which is the schedule's own
 * order. Selected items travel unchanged: nothing is dropped or repriced.
 */
export function scheduleFromManualDays(days: readonly ManualDay[]): Schedule {
  return {
    days: [...days]
      .filter((day) => day.stops.length > 0)
      .sort((left, right) => left.date.localeCompare(right.date))
      .map((day) => ({
        date: day.date,
        stops: day.stops.map((stop): ScheduleStop => ({
          placeId: stop.placeId,
          startAt: `${day.date}T${stop.start}:00+07:00`,
          endAt: `${day.date}T${stop.end}:00+07:00`,
          selectedItems: stop.items.map((item) => ({
            itemId: item.itemId,
            quantity: item.quantity,
            memberIds: [...item.memberIds],
          })),
        })),
      })),
  };
}

/** Reads a stored schedule back into editable days, for editing a draft. */
export function manualDaysFromSchedule(schedule: Schedule): ManualDay[] {
  return schedule.days.map((day) => ({
    date: day.date,
    stops: day.stops.map((stop, index) => ({
      key: `${day.date}-${stop.placeId}-${index}`,
      placeId: stop.placeId,
      placeName: stop.placeId,
      // `HH:MM` of an ISO datetime, or empty when it cannot be read: the field
      // is then left for the user to fill, never guessed.
      start: clockOfIso(stop.startAt) ?? "",
      end: clockOfIso(stop.endAt) ?? "",
      items: stop.selectedItems.map((item) => ({
        itemId: item.itemId,
        quantity: item.quantity,
        memberIds: [...item.memberIds],
      })),
    })),
  }));
}

/** The `HH:MM` of an ISO datetime, or `null`. */
export function clockOfIso(iso: string): string | null {
  const match = /T(\d{2}:\d{2})/.exec(iso);

  return match?.[1] ?? null;
}

/** One stop's total, from the prices the backend already returned. */
export function stopTotal(
  stop: ManualStop,
  prices: ReadonlyMap<string, number>,
): number {
  return stop.items.reduce((total, item) => {
    const unit = prices.get(`${stop.placeId}|${item.itemId}`) ?? 0;

    // Every assigned member is charged the whole item, like the backend.
    return total + unit * item.quantity * item.memberIds.length;
  }, 0);
}

/** The schedule total, from the same prices. A preview, never the decision. */
export function scheduleTotal(
  days: readonly ManualDay[],
  prices: ReadonlyMap<string, number>,
): number {
  return days.reduce(
    (total, day) =>
      total + day.stops.reduce((sum, stop) => sum + stopTotal(stop, prices), 0),
    0,
  );
}
