import type { Schedule, ScheduleStop } from "../lib/api";
import { formatClock } from "../lib/format";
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
  date,
  stop,
  placeName,
}: {
  index: number;
  date: string;
  stop: ScheduleStop;
  placeName: string;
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
            className="block font-medium break-words"
          >
            {placeName}
          </label>
          <p className="text-xs text-muted-foreground">{stop.placeId}</p>

          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            <label className="flex items-center gap-1">
              <span className="text-muted-foreground">Từ</span>
              <Input
                type="time"
                name={`startAt-${index}`}
                defaultValue={formatClock(stop.startAt)}
                className="w-auto py-1"
              />
            </label>
            <label className="flex items-center gap-1">
              <span className="text-muted-foreground">đến</span>
              <Input
                type="time"
                name={`endAt-${index}`}
                defaultValue={formatClock(stop.endAt)}
                className="w-auto py-1"
              />
            </label>
          </div>

          {stop.selectedItems.length > 0 && (
            <ul className="mt-2 text-xs text-muted-foreground">
              {stop.selectedItems.map((item) => (
                <li key={item.itemId}>
                  {item.itemId} × {item.quantity}
                </li>
              ))}
            </ul>
          )}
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
