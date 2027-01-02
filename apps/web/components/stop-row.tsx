import type { Schedule, ScheduleStop } from "../lib/api";
import { formatClock } from "../lib/format";
import { SelectedItems } from "./selected-items";
import { Input } from "./ui/input";

/**
 * One stop of a draft, as an editable row.
 *
 * The row is a plain form field: the checkbox decides whether the stop stays,
 * and the times are editable in place. Nothing here is interactive client
 * code, so the page works without JavaScript.
 *
 * The hidden `items-N` field carries the selected menu items unchanged, so a
 * pin or a time edit never silently drops what the agent chose.
 */
export function StopRow({
  index,
  position,
  date,
  stop,
  placeName,
  location,
  itemNames,
  memberNames,
}: {
  index: number;
  /** The 1-based position inside its day, for the number shown. */
  position?: number;
  date: string;
  stop: ScheduleStop;
  placeName: string;
  /** District and address, or `null` when the place could not be read. */
  location: string | null;
  /** Menu item id to name; an id missing here is shown as the id. */
  itemNames: ReadonlyMap<string, string>;
  /** User id to display name; an id missing here is shown as the id. */
  memberNames: ReadonlyMap<string, string>;
}) {
  return (
    <li className="rounded-lg border border-border bg-surface p-3 shadow-soft">
      <input type="hidden" name={`placeId-${index}`} value={stop.placeId} />
      <input type="hidden" name={`date-${index}`} value={date} />
      <input
        type="hidden"
        name={`items-${index}`}
        value={JSON.stringify(stop.selectedItems)}
      />

      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-surface-muted text-xs font-semibold text-muted-foreground tabular-nums"
        >
          {position ?? index + 1}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-2">
            <input
              type="checkbox"
              id={`keep-${index}`}
              name={`keep-${index}`}
              defaultChecked
              className="mt-1.5 accent-[var(--primary)]"
            />
            <div className="min-w-0 flex-1">
              <label
                htmlFor={`keep-${index}`}
                className="flex flex-wrap items-baseline gap-x-2 gap-y-1 font-medium"
              >
                <span className="break-words">{placeName}</span>
                <span className="text-xs font-normal text-muted-foreground">
                  giữ điểm này
                </span>
              </label>
              {location !== null && (
                <p className="text-xs text-muted-foreground">{location}</p>
              )}

              <div className="mt-2 flex flex-wrap items-end gap-x-3 gap-y-2 text-sm">
                <label className="flex items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">Từ</span>
                  <Input
                    type="time"
                    name={`startAt-${index}`}
                    defaultValue={formatClock(stop.startAt)}
                    className="w-auto py-1"
                  />
                </label>
                <label className="flex items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">đến</span>
                  <Input
                    type="time"
                    name={`endAt-${index}`}
                    defaultValue={formatClock(stop.endAt)}
                    className="w-auto py-1"
                  />
                </label>
              </div>

              <SelectedItems
                items={stop.selectedItems}
                itemNames={itemNames}
                memberNames={memberNames}
              />
            </div>
          </div>
        </div>
      </div>
    </li>
  );
}

/** Every day of a schedule, oldest first, with its stops numbered. */
export function scheduleRows(schedule: Schedule): {
  index: number;
  date: string;
  stop: ScheduleStop;
}[] {
  const rows: { index: number; date: string; stop: ScheduleStop }[] = [];

  for (const day of schedule.days) {
    for (const stop of day.stops) {
      rows.push({ index: rows.length, date: day.date, stop });
    }
  }

  return rows;
}
