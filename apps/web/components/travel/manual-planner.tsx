"use client";

import { useActionState, useState } from "react";

import {
  addMinutes,
  manualProblems,
  membersForGroup,
  moveStopTo,
  pruneStalePayers,
  scheduleTotal,
  stopProblem,
} from "../../lib/manual-mode";
import type {
  ManualDay,
  ManualStop,
  PickablePlace,
  PickableItem,
} from "../../lib/manual-mode";
import {
  initialManualState,
  type ManualFormState,
} from "../../lib/manual-form";
import { Alert } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Card } from "../ui/card";
import { Field } from "../ui/field";
import { Input, Select } from "../ui/input";
import { SubmitButton } from "../ui/submit-button";
import { cn } from "../../lib/cn";

/**
 * The Manual Mode planner.
 *
 * It is a client component because arranging stops is local editing: the user
 * adds, reorders and removes before anything is sent, and the structural check
 * must react to every keystroke. The backend is still the authority: this form
 * only refuses to send what the schedule contract would reject outright.
 *
 * Nothing is saved here. Submitting stores the schedule as the user's private
 * draft, and the existing review page performs Save with its own confirmation,
 * revalidation and idempotency.
 */
export function ManualPlanner({
  action,
  places,
  itemsByPlace,
  membersByGroup,
  today,
  groups,
  defaultGroupId,
  prices,
  requestId,
  mode,
}: {
  action: (
    state: ManualFormState,
    formData: FormData,
  ) => Promise<ManualFormState>;
  places: readonly PickablePlace[];
  /** Menu items per place id; a place with none can still be a stop. */
  itemsByPlace: Readonly<Record<string, readonly PickableItem[]>>;
  /**
   * Active members per group id: who an item can be charged to. Keyed by
   * group so the payer list always follows the group chosen in the form.
   */
  membersByGroup: Readonly<
    Record<string, readonly { readonly id: string; readonly name: string }[]>
  >;
  today: string;
  groups: readonly { readonly id: string; readonly name: string }[];
  defaultGroupId: string;
  /** `placeId|itemId` to unit price, for the preview only. */
  prices: Readonly<Record<string, number>>;
  /**
   * The measured request of this page open, or "" when none was opened.
   *
   * It is a hidden field of the form that creates the draft, so the plan stores
   * it and Save reads it back. Edits after that keep it: it lives on the plan.
   */
  requestId: string;
  /** `manual` for this page, or "" alongside an empty request id. */
  mode: string;
}) {
  const [state, formAction] = useActionState(action, initialManualState());
  const [date, setDate] = useState(
    state.values.date === "" ? today : state.values.date,
  );
  const [days, setDays] = useState<readonly ManualDay[]>([]);
  const [picking, setPicking] = useState("");
  // The group select is rendered above the draft form, so its value is held
  // here and submitted by a hidden field inside the form. Without it the form
  // posted no group at all and the action rejected every draft.
  const [groupId, setGroupId] = useState(defaultGroupId);

  // Payers belong to the chosen group, so the list is derived from it (never
  // stored separately, where it could go stale). Changing group drops payers
  // who are not in the new group, so an item cannot silently keep a payer from
  // the previous one; `manualProblems` then asks for a fresh pick.
  const members = membersForGroup(membersByGroup, groupId);
  const changeGroup = (nextGroupId: string) => {
    setGroupId(nextGroupId);
    const valid = new Set(
      membersForGroup(membersByGroup, nextGroupId).map((m) => m.id),
    );
    setDays((current) => pruneStalePayers(current, valid));
  };

  const problems = manualProblems(days);
  const priceMap = new Map(Object.entries(prices));
  const total = scheduleTotal(days, priceMap);
  const stopCount = days.reduce((count, day) => count + day.stops.length, 0);

  const addStop = (place: PickablePlace) => {
    const start = "09:00";
    const stop: ManualStop = {
      key: `${place.id}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      placeId: place.id,
      placeName: place.name,
      start,
      end: addMinutes(start, Math.max(place.typicalDurationMin, 30)),
      items: [],
    };

    setDays((current) => {
      const day = current.find((entry) => entry.date === date);

      if (day === undefined) {
        return [...current, { date, stops: [stop] }].sort((left, right) =>
          left.date.localeCompare(right.date),
        );
      }

      return current.map((entry) =>
        entry.date === date
          ? { ...entry, stops: [...entry.stops, stop] }
          : entry,
      );
    });
  };

  const updateStop = (
    stopKey: string,
    change: (stop: ManualStop) => ManualStop,
  ) => {
    setDays((current) =>
      current.map((day) => ({
        ...day,
        stops: day.stops.map((stop) =>
          stop.key === stopKey ? change(stop) : stop,
        ),
      })),
    );
  };

  const removeStop = (stopKey: string) => {
    setDays((current) =>
      current
        .map((day) => ({
          ...day,
          stops: day.stops.filter((stop) => stop.key !== stopKey),
        }))
        .filter((day) => day.stops.length > 0),
    );
  };

  const moveStop = (stopKey: string, direction: -1 | 1) => {
    setDays((current) =>
      current.map((day) => {
        const index = day.stops.findIndex((stop) => stop.key === stopKey);

        if (index === -1) {
          return day;
        }

        const stops = moveStopTo(day.stops, stopKey, index + direction);

        return stops === day.stops ? day : { ...day, stops };
      }),
    );
  };

  // Drag-and-drop is one more control over the same draft state: it calls the
  // same `moveStopTo` as the arrows, and never submits or stores anything.
  const [drag, setDrag] = useState<{
    readonly date: string;
    readonly key: string;
    readonly over: number | null;
  } | null>(null);

  const dropStop = (date: string, toIndex: number) => {
    const source = drag;

    setDrag(null);

    if (source === null || source.date !== date) {
      return;
    }

    setDays((current) =>
      current.map((day) => {
        if (day.date !== date) {
          return day;
        }

        const stops = moveStopTo(day.stops, source.key, toIndex);

        return stops === day.stops ? day : { ...day, stops };
      }),
    );
  };

  return (
    <>
      {state.error !== null && (
        <Alert tone="error" className="mb-4">
          {state.error}
        </Alert>
      )}

      {state.problems.length > 0 && (
        <Alert tone="warning" title="Chưa gửi được lịch trình" className="mb-4">
          <ul className="ml-4 list-disc">
            {state.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </Alert>
      )}

      <Card className="mb-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="accent">Chế độ thủ công</Badge>
          <span className="text-xs text-muted-foreground">
            Bạn tự chọn điểm dừng. Không có agent nào chạy, và ngân sách được
            tính bằng cùng một bộ tính giá của backend.
          </span>
        </div>
      </Card>

      <div className="mb-4 grid gap-4 sm:grid-cols-2">
        <Field label="Ngày" error={state.fieldErrors.date}>
          <Input
            type="date"
            value={date}
            min={today}
            onChange={(event) => setDate(event.target.value)}
          />
        </Field>

        <Field
          label="Nhóm"
          hint="Lịch trình luôn thuộc về một nhóm."
          error={state.fieldErrors.groupId}
        >
          <Select
            name="groupId"
            value={groupId}
            onChange={(event) => changeGroup(event.target.value)}
            required
          >
            <option value="" disabled>
              Chọn nhóm
            </option>
            {groups.map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <Card className="mb-4">
        <h2 className="font-display text-base font-semibold">Thêm điểm dừng</h2>
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
            <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Địa điểm
            </span>
            <Select
              value={picking}
              onChange={(event) => setPicking(event.target.value)}
            >
              <option value="">Chọn một địa điểm</option>
              {places.map((place) => (
                <option key={place.id} value={place.id}>
                  {place.name} · {place.district}
                </option>
              ))}
            </Select>
          </label>
          <button
            type="button"
            className="rounded-md border border-border px-3 py-2 text-sm font-medium disabled:opacity-60"
            disabled={picking === ""}
            onClick={() => {
              const place = places.find((entry) => entry.id === picking);

              if (place !== undefined) {
                addStop(place);
              }
            }}
          >
            Thêm vào {date}
          </button>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Điểm dừng được thêm vào ngày đang chọn ở trên.
        </p>
      </Card>

      {days.length === 0 ? (
        <p className="rounded-md border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
          Chưa có điểm dừng nào. Chọn một địa điểm và thêm vào lịch trình.
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {days.map((day) => (
            <section key={day.date}>
              <header className="mb-2 flex flex-wrap items-baseline gap-x-2 border-b border-border/70 pb-1.5">
                <h2 className="font-display text-base font-semibold">
                  {day.date}
                </h2>
                <span className="ml-auto text-xs text-muted-foreground">
                  {day.stops.length} điểm dừng
                </span>
              </header>
              <ol className="flex flex-col gap-3">
                {day.stops.map((stop, position) => (
                  <StopEditor
                    key={stop.key}
                    stop={stop}
                    position={position + 1}
                    items={itemsByPlace[stop.placeId] ?? []}
                    members={members}
                    priceFor={(itemId) =>
                      priceMap.get(`${stop.placeId}|${itemId}`) ?? 0
                    }
                    onChange={(change) => updateStop(stop.key, change)}
                    onRemove={() => removeStop(stop.key)}
                    onMove={(direction) => moveStop(stop.key, direction)}
                    dragState={
                      drag === null
                        ? "idle"
                        : drag.key === stop.key
                          ? "dragging"
                          : drag.date === day.date && drag.over === position
                            ? "over"
                            : "idle"
                    }
                    onDragStart={() =>
                      setDrag({ date: day.date, key: stop.key, over: null })
                    }
                    onDragOverItem={() =>
                      setDrag((current) =>
                        current === null || current.date !== day.date
                          ? current
                          : current.over === position
                            ? current
                            : { ...current, over: position },
                      )
                    }
                    onDropItem={() => dropStop(day.date, position)}
                    onDragEnd={() => setDrag(null)}
                  />
                ))}
              </ol>
            </section>
          ))}
        </div>
      )}

      <Card className="mt-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-display text-base font-semibold">
            Chi phí tạm tính
          </h2>
          <span className="text-xs text-muted-foreground">
            {days.length} ngày · {stopCount} điểm dừng
          </span>
        </div>
        <p className="mt-1 text-sm">{total.toLocaleString("vi-VN")} VND</p>
        <p className="mt-1 text-xs text-muted-foreground">
          Chỉ là xem trước từ giá đã có: backend tính lại bằng bộ tính giá của
          nó khi mở bản nháp và khi Lưu.
        </p>
      </Card>

      {problems.length > 0 && (
        <Alert tone="warning" title="Cần sửa trước khi gửi" className="mt-4">
          <ul className="ml-4 list-disc">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </Alert>
      )}

      <form action={formAction} className="mt-4">
        <input type="hidden" name="date" value={date} />
        <input type="hidden" name="groupId" value={groupId} />
        <input type="hidden" name="days" value={JSON.stringify(days)} />
        {/* The measured request of this page open, carried to the draft. */}
        <input type="hidden" name="requestId" value={requestId} />
        <input type="hidden" name="mode" value={mode} />
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton
            pendingLabel="Đang mở bản nháp…"
            disabled={problems.length > 0}
          >
            Xem lại và lưu
          </SubmitButton>
          <p className="text-xs text-muted-foreground">
            Bước tiếp theo là trang xem lại: ở đó bạn sửa lần cuối và bấm Lưu để
            chia sẻ cho nhóm.
          </p>
        </div>
      </form>
    </>
  );
}

/** One stop: its times, its items and who pays for them. */
function StopEditor({
  stop,
  position,
  items,
  members,
  priceFor,
  onChange,
  onRemove,
  onMove,
  dragState,
  onDragStart,
  onDragOverItem,
  onDropItem,
  onDragEnd,
}: {
  stop: ManualStop;
  position: number;
  items: readonly PickableItem[];
  members: readonly { readonly id: string; readonly name: string }[];
  priceFor: (itemId: string) => number;
  onChange: (change: (stop: ManualStop) => ManualStop) => void;
  onRemove: () => void;
  onMove: (direction: -1 | 1) => void;
  /** Visual drag state; also announced in text, never by colour alone. */
  dragState: "idle" | "dragging" | "over";
  onDragStart: () => void;
  onDragOverItem: () => void;
  onDropItem: () => void;
  onDragEnd: () => void;
}) {
  const problem = stopProblem(stop);
  const [defaultMember] = members;

  return (
    <li
      // The whole card is the drag handle and the drop target. Only the
      // gestures live here: the order change itself goes through the same
      // `moveStopTo` as the arrow buttons.
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        // Firefox needs data set, or the drag never starts.
        event.dataTransfer.setData("text/plain", stop.key);
        onDragStart();
      }}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        onDragOverItem();
      }}
      onDrop={(event) => {
        event.preventDefault();
        onDropItem();
      }}
      onDragEnd={onDragEnd}
      className={cn(
        "rounded-lg border bg-surface p-3 shadow-soft sm:p-4",
        dragState === "dragging" && "border-dashed border-primary opacity-60",
        dragState === "over" && "border-primary ring-2 ring-primary/40",
        dragState === "idle" && "border-border",
      )}
    >
      <div className="flex flex-wrap items-start gap-2">
        <span
          aria-hidden="true"
          title="Kéo để đổi thứ tự"
          className="mt-0.5 grid size-6 shrink-0 cursor-grab place-items-center rounded-full bg-surface-muted text-xs font-semibold text-muted-foreground tabular-nums"
        >
          {position}
        </span>
        <span className="sr-only" aria-live="polite">
          {dragState === "dragging"
            ? `Đang kéo điểm dừng ${position}.`
            : dragState === "over"
              ? `Thả để đặt vào vị trí ${position}.`
              : ""}
        </span>
        <div className="min-w-0 flex-1">
          <p className="break-words font-medium">{stop.placeName}</p>
          <div className="mt-2 flex flex-wrap items-end gap-x-3 gap-y-2 text-sm">
            <label className="flex items-center gap-1.5">
              <span className="text-xs text-muted-foreground">Từ</span>
              <Input
                type="time"
                value={stop.start}
                aria-invalid={problem !== null}
                onChange={(event) => {
                  const start = event.target.value;

                  onChange((current) => ({
                    ...current,
                    start,
                    // Keep the duration when the start moves, so the pair stays ordered.
                    end:
                      start !== "" && current.end <= start
                        ? addMinutes(start, 60)
                        : current.end,
                  }));
                }}
                className="w-auto py-1"
              />
            </label>
            <label className="flex items-center gap-1.5">
              <span className="text-xs text-muted-foreground">đến</span>
              <Input
                type="time"
                value={stop.end}
                aria-invalid={problem !== null}
                onChange={(event) => {
                  const end = event.target.value;

                  onChange((current) => ({ ...current, end }));
                }}
                className="w-auto py-1"
              />
            </label>
          </div>

          {problem !== null && (
            <p className="mt-1 text-xs text-danger" role="alert">
              {problem}
            </p>
          )}

          {items.length > 0 && (
            <div className="mt-3">
              <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                Mục đã chọn
              </p>
              <ul className="mt-1 flex flex-col gap-1.5">
                {items.map((item) => {
                  const chosen = stop.items.find(
                    (entry) => entry.itemId === item.itemId,
                  );

                  return (
                    <li
                      key={item.itemId}
                      className="flex flex-wrap items-center gap-2 text-sm"
                    >
                      <input
                        type="checkbox"
                        id={`${stop.key}-${item.itemId}`}
                        checked={chosen !== undefined}
                        className="accent-[var(--primary)]"
                        onChange={(event) => {
                          onChange((current) => ({
                            ...current,
                            items: event.target.checked
                              ? [
                                  ...current.items,
                                  {
                                    itemId: item.itemId,
                                    quantity: 1,
                                    memberIds:
                                      defaultMember === undefined
                                        ? []
                                        : [defaultMember.id],
                                  },
                                ]
                              : current.items.filter(
                                  (entry) => entry.itemId !== item.itemId,
                                ),
                          }));
                        }}
                      />
                      <label
                        htmlFor={`${stop.key}-${item.itemId}`}
                        className="min-w-0 flex-1"
                      >
                        {item.name}{" "}
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {item.priceVnd.toLocaleString("vi-VN")} đ
                        </span>
                      </label>
                      {chosen !== undefined && (
                        <>
                          <Input
                            type="number"
                            min={1}
                            value={chosen.quantity}
                            aria-label={`Số lượng ${item.name}`}
                            className="w-16 py-1"
                            onChange={(event) => {
                              const quantity = Math.max(
                                1,
                                Number(event.target.value) || 1,
                              );

                              onChange((current) => ({
                                ...current,
                                items: current.items.map((entry) =>
                                  entry.itemId === item.itemId
                                    ? { ...entry, quantity }
                                    : entry,
                                ),
                              }));
                            }}
                          />
                          <Select
                            aria-label={`Người trả ${item.name}`}
                            value={chosen.memberIds[0] ?? ""}
                            className="w-auto py-1"
                            onChange={(event) => {
                              const memberIds =
                                event.target.value === ""
                                  ? []
                                  : [event.target.value];

                              onChange((current) => ({
                                ...current,
                                items: current.items.map((entry) =>
                                  entry.itemId === item.itemId
                                    ? { ...entry, memberIds }
                                    : entry,
                                ),
                              }));
                            }}
                          >
                            <option value="">Chọn người trả</option>
                            {members.map((member) => (
                              <option key={member.id} value={member.id}>
                                {member.name}
                              </option>
                            ))}
                          </Select>
                          <span className="text-xs text-muted-foreground tabular-nums">
                            {(
                              priceFor(item.itemId) * chosen.quantity
                            ).toLocaleString("vi-VN")}{" "}
                            đ
                          </span>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>

        <div className="flex shrink-0 flex-col gap-1">
          <button
            type="button"
            aria-label={`Di chuyển ${stop.placeName} lên`}
            className="rounded-md border border-border px-2 py-1 text-xs"
            onClick={() => onMove(-1)}
          >
            ↑
          </button>
          <button
            type="button"
            aria-label={`Di chuyển ${stop.placeName} xuống`}
            className="rounded-md border border-border px-2 py-1 text-xs"
            onClick={() => onMove(1)}
          >
            ↓
          </button>
          <button
            type="button"
            aria-label="Xoá điểm dừng"
            className="rounded-md border border-border px-2 py-1 text-xs text-danger"
            onClick={onRemove}
          >
            ✕
          </button>
        </div>
      </div>
    </li>
  );
}
