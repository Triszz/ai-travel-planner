"use client";

import { useActionState, useState } from "react";
import type { FormEvent } from "react";

import { formatDate } from "../../lib/format";
import { messageForProblem } from "../../lib/problems";
import { stopTimeProblem, weekdayOf } from "../../lib/schedule-view";
import { Alert } from "../ui/alert";
import { Button } from "../ui/button";
import { PlaceImage } from "./place-image";
import { Badge } from "../ui/badge";
import { Input } from "../ui/input";
import { SubmitButton } from "../ui/submit-button";

type DraftEditState = {
  readonly error: string | null;
  readonly requiresReload: boolean;
};

/** The place information a stop card shows, loaded once per place. */
export interface CandidatePlace {
  readonly name: string;
  /** The category key, for the illustration. */
  readonly category: string;
  /** The Vietnamese category, for the label. */
  readonly categoryLabel: string;
  readonly district: string | null;
  readonly address: string | null;
  /** The menu items of the place, so a chosen item has a name. */
  readonly menu: readonly {
    readonly itemId: string;
    readonly name: string;
  }[];
}

/** One stop, already flattened for the form. */
export interface CandidateStop {
  /** The position in the whole schedule: the `-${index}` suffix. */
  readonly index: number;
  /** The 1-based position inside its day, for the reader. */
  readonly position: number;
  readonly date: string;
  readonly placeId: string;
  /** `HH:MM` of the backend time, or `null` when it cannot be read. */
  readonly start: string | null;
  readonly end: string | null;
  /** The raw values, shown when they cannot be read as a clock time. */
  readonly rawStart: string;
  readonly rawEnd: string;
  readonly items: readonly {
    readonly itemId: string;
    readonly quantity: number;
    /** Who the item is for. It travels with the item: Save rejects an item without it. */
    readonly memberIds: readonly string[];
  }[];
  readonly place: CandidatePlace;
}

export interface CandidateDay {
  readonly date: string;
  readonly stops: readonly CandidateStop[];
}

/**
 * The candidate stops of one draft, grouped by day and editable in place.
 *
 * It is a client component for one reason: the start and end of a stop are a
 * pair, so the "end must be after start" check needs both values before the
 * request is sent. Everything else is a plain form: the checkbox decides
 * whether a stop stays, and the times are ordinary inputs.
 *
 * A stop is never dropped from the page because it looks wrong. An unreadable
 * time is shown with its raw value and an empty field to correct, and the day
 * keeps every stop the backend returned.
 */
export function CandidateEditor({
  action,
  planId,
  etag,
  days,
  blocking,
}: {
  /** Bound state action returned by confirmCandidates. */
  action: (
    previous: DraftEditState,
    formData: FormData,
  ) => Promise<DraftEditState>;
  planId: string;
  etag: string;
  days: readonly CandidateDay[];
  /** Reasons the schedule cannot be sent yet, if any. */
  blocking: readonly string[];
}) {
  const [errors, setErrors] = useState<Record<number, string>>({});
  const [editState, editFormAction] = useActionState(action, {
    error: null,
    requiresReload: false,
  });

  const stopCount = days.reduce((total, day) => total + day.stops.length, 0);

  /**
   * Checks every kept stop before the request leaves the browser.
   *
   * The same rule is enforced again by the server action and by the backend;
   * this pass only saves a round trip and names the stop that is wrong.
   */
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    const data = new FormData(event.currentTarget);
    const next: Record<number, string> = {};

    for (const day of days) {
      for (const stop of day.stops) {
        if (data.get(`keep-${stop.index}`) === null) {
          continue;
        }

        const problem = stopTimeProblem(
          String(data.get(`startAt-${stop.index}`) ?? ""),
          String(data.get(`endAt-${stop.index}`) ?? ""),
        );

        if (problem !== null) {
          next[stop.index] = problem;
        }
      }
    }

    setErrors(next);

    if (Object.keys(next).length > 0) {
      event.preventDefault();
    }
  };

  return (
    <form
      action={editFormAction}
      onSubmit={onSubmit}
      className="flex flex-col gap-6"
    >
      <input type="hidden" name="planId" value={planId} />
      <input type="hidden" name="etag" value={etag} />
      <input type="hidden" name="stopCount" value={stopCount} />

      {days.map((day) => (
        <DaySection key={day.date} day={day} errors={errors} />
      ))}

      {editState.error !== null && (
        <Alert tone="error">
          {messageForProblem({ status: 400, code: editState.error })}
          {editState.requiresReload && (
            <span className="mt-2 block">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  window.location.reload();
                }}
              >
                T?i l?i b?n nh�p m?i nh?t
              </Button>
              <span className="ml-2 text-xs">
                Xem l?i l?ch tr�nh r?i g?i l?i thay d?i c?a b?n.
              </span>
            </span>
          )}
        </Alert>
      )}

      {blocking.length > 0 && (
        <div className="rounded-md border border-warning/40 bg-warning/8 px-4 py-3 text-sm text-warning">
          <p className="font-semibold">Chưa thể xem lịch trình</p>
          <ul className="mt-1 ml-4 list-disc">
            {blocking.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton
          pendingLabel="Đang cập nhật…"
          disabled={blocking.length > 0}
        >
          Xác nhận và xem lịch trình
        </SubmitButton>
        <p className="text-xs text-muted-foreground">
          Bản nháp vẫn là riêng của bạn: chưa ai trong nhóm thấy được cho tới
          khi bạn Lưu ở bước sau.
        </p>
      </div>
    </form>
  );
}

/** One day of the itinerary: its heading and its numbered stops. */
function DaySection({
  day,
  errors,
}: {
  day: CandidateDay;
  errors: Record<number, string>;
}) {
  const weekday = weekdayOf(day.date);

  return (
    <section>
      <header className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-border pb-2">
        <h2 className="font-display text-lg font-semibold">
          {weekday === null ? day.date : weekday}
        </h2>
        <span className="text-sm text-muted-foreground">
          {formatDate(day.date)}
        </span>
        <span className="ml-auto text-xs text-muted-foreground">
          {day.stops.length} điểm dừng
        </span>
      </header>

      {day.stops.length === 0 ? (
        <p className="rounded-md border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
          Ngày này không có điểm dừng nào. Backend yêu cầu mỗi ngày ít nhất một
          điểm, nên hãy tạo lại lịch trình nếu đây là kết quả bạn nhận được.
        </p>
      ) : (
        <ol className="flex flex-col gap-3">
          {day.stops.map((stop) => (
            <StopCard key={stop.index} stop={stop} error={errors[stop.index]} />
          ))}
        </ol>
      )}
    </section>
  );
}

/**
 * One stop: its place, its time and its chosen items.
 *
 * The hidden fields carry the place, the date and the menu items unchanged, so
 * a pin or a time edit never silently drops what the agent chose.
 */
function StopCard({
  stop,
  error,
}: {
  stop: CandidateStop;
  error: string | undefined;
}) {
  const { place } = stop;
  const menuNames = new Map(place.menu.map((item) => [item.itemId, item.name]));

  return (
    <li className="rounded-lg border border-border bg-surface p-3 shadow-soft sm:p-4">
      <input
        type="hidden"
        name={`placeId-${stop.index}`}
        value={stop.placeId}
      />
      <input type="hidden" name={`date-${stop.index}`} value={stop.date} />
      <input
        type="hidden"
        name={`items-${stop.index}`}
        value={JSON.stringify(stop.items)}
      />

      <div className="flex gap-3 sm:gap-4">
        <PlaceImage
          category={place.category}
          name={place.name}
          size="thumb"
          className="mt-1"
        />

        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-3">
            <input
              type="checkbox"
              id={`keep-${stop.index}`}
              name={`keep-${stop.index}`}
              defaultChecked
              className="mt-1.5 accent-[var(--primary)]"
            />
            <div className="min-w-0 flex-1">
              <label
                htmlFor={`keep-${stop.index}`}
                className="flex flex-wrap items-baseline gap-x-2 gap-y-1 font-medium"
              >
                <span className="text-xs font-semibold text-muted-foreground tabular-nums">
                  {stop.position}.
                </span>
                <span className="break-words">{place.name}</span>
                {place.categoryLabel !== "" && (
                  <Badge tone="neutral">{place.categoryLabel}</Badge>
                )}
              </label>

              {place.district !== null && (
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {place.district}
                  {place.address === null ? "" : ` · ${place.address}`}
                </p>
              )}

              <div className="mt-2 flex flex-wrap items-end gap-x-3 gap-y-2 text-sm">
                <label className="flex items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">Từ</span>
                  <Input
                    type="time"
                    name={`startAt-${stop.index}`}
                    required
                    defaultValue={stop.start ?? ""}
                    aria-invalid={error !== undefined}
                    className="w-auto py-1"
                  />
                </label>
                <label className="flex items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">đến</span>
                  <Input
                    type="time"
                    name={`endAt-${stop.index}`}
                    required
                    defaultValue={stop.end ?? ""}
                    aria-invalid={error !== undefined}
                    className="w-auto py-1"
                  />
                </label>
              </div>

              {(stop.start === null || stop.end === null) && (
                <p className="mt-1 text-xs text-warning">
                  Giờ gốc không đọc được ({stop.rawStart} – {stop.rawEnd}). Hãy
                  nhập lại giờ cho điểm này.
                </p>
              )}

              {error !== undefined && (
                <p className="mt-1 text-xs text-danger" role="alert">
                  {error}
                </p>
              )}

              {stop.items.length > 0 && (
                <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  {stop.items.map((item) => (
                    <li key={item.itemId}>
                      {menuNames.get(item.itemId) ?? item.itemId} ×{" "}
                      {item.quantity}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      </div>
    </li>
  );
}
