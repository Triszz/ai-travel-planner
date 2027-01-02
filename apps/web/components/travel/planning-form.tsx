"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import type { FormEvent } from "react";

import { Alert } from "../ui/alert";
import { Card } from "../ui/card";
import { Field } from "../ui/field";
import { Input, Select, Textarea } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { SubmitButton } from "../ui/submit-button";
import { PLANNING_TIMEOUT_SECONDS } from "../../lib/constants";
import type { GroupChoice } from "../../lib/group-selection";
import {
  initialPlanFormState,
  limitAlertView,
  validatePlanForm,
} from "../../lib/plan-form";
import type { PlanField, PlanFormState } from "../../lib/plan-form";
import { newPlanningIdempotencyKey } from "../../lib/api";

/**
 * The planning form.
 *
 * It is a client component for one reason: `useActionState` keeps the state the
 * action returns, so a validation or API error can be shown without losing what
 * the user typed. The action itself still runs on the server, and the prompt
 * never travels in a URL.
 *
 * The form is checked twice. Here, on submit, so an obviously wrong group id or
 * a past date is reported immediately in Vietnamese; and again in the action,
 * which is reachable by a direct POST. The browser's own `required`, `min` and
 * `maxLength` still run first, so the date picker cannot offer a past day.
 *
 * Two submits share the form. The first starts the run. If the run comes back
 * incomplete, the returned state carries its draft and a second, explicit
 * button appears: an unvalidated schedule is never stored on its own.
 */
export function PlanningForm({
  action,
  today,
  groups,
  choice,
  places,
  requestId,
  mode,
}: {
  action: (state: PlanFormState, formData: FormData) => Promise<PlanFormState>;
  today: string;
  /** The caller's groups, from `GET /groups`: the only selectable ones. */
  groups: readonly { readonly id: string; readonly name: string }[];
  /** The resolved selection: a group from the list, none, or a stale id. */
  choice: GroupChoice;
  /** The places a day can start from; empty when they could not be loaded. */
  places: readonly {
    readonly id: string;
    readonly name: string;
    readonly district: string;
  }[];
  /**
   * The measured request of this page open, or "" when none was opened.
   *
   * It is submitted with every intent (run and confirm), so the draft and its
   * edits keep one id. It is not a secret and not an authorization: the
   * backend re-checks it against the stored plan at Save.
   */
  requestId: string;
  /** `agent` for this page, or "" alongside an empty request id. */
  mode: string;
}) {
  const [state, formAction, pending] = useActionState(
    action,
    initialPlanFormState(),
  );
  const [clientErrors, setClientErrors] = useState<
    Partial<Record<PlanField, string>>
  >({});
  /**
   * Which submit is running, so the wait describes the right work.
   *
   * `useActionState` only reports that something is pending. The confirm button
   * stores a draft that already exists, while the primary one runs the agent,
   * and they can take very different amounts of time.
   */
  const [pendingIntent, setPendingIntent] = useState<"run" | "confirm">("run");
  /**
   * The `Idempotency-Key` of the current run submit. A new key is minted when
   * the user starts a new logical planning operation; rerenders and transport
   * retries of that same submitted key never regenerate it.
   */
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() =>
    newPlanningIdempotencyKey(),
  );

  /**
   * Stops the submit when a field is invalid.
   *
   * Nothing is lost: the inputs are uncontrolled, so their DOM values stay
   * exactly as typed, and the server state keeps the same values as well.
   */
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    const data = new FormData(event.currentTarget);
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const isRun = !(
      submitter instanceof HTMLButtonElement && submitter.value === "confirm"
    );

    setPendingIntent(isRun ? "run" : "confirm");
    if (isRun) {
      // Fresh key for a new logical operation, captured in the submitted
      // FormData. Any transport retry of this same submission reuses it.
      const key = newPlanningIdempotencyKey();
      setIdempotencyKey(key);
      data.set("idempotencyKey", key);
    }

    const errors = validatePlanForm(
      {
        prompt: String(data.get("prompt") ?? ""),
        date: String(data.get("date") ?? ""),
        groupId: String(data.get("groupId") ?? ""),
        hoursFrom: String(data.get("hoursFrom") ?? ""),
        hoursTo: String(data.get("hoursTo") ?? ""),
        startingPoint: String(data.get("startingPoint") ?? ""),
        // Not validated here: the request id is opaque to the browser and the
        // backend re-checks both values. They are passed so the value has the
        // form's own type.
        requestId,
        mode,
      },
      today,
    );

    setClientErrors(errors);

    if (Object.keys(errors).length > 0) {
      event.preventDefault();
    }
  };

  // The local check runs first: it is the most recent one for this submit.
  const fieldErrors = (field: PlanField): string | undefined =>
    clientErrors[field] ?? state.fieldErrors[field];

  return (
    <>
      <Errors state={state} waiting={pending} />

      <Card>
        <form
          action={formAction}
          onSubmit={onSubmit}
          className="flex flex-col gap-4"
        >
          {/*
            The measured request of this page open. Both values are hidden
            fields of the one form, so every intent (start a run, confirm a
            draft) carries the same id: an edit never starts a new request.
          */}
          <input type="hidden" name="requestId" value={requestId} />
          <input type="hidden" name="mode" value={mode} />
          {/*
            One key per logical planning operation. `onSubmit` mints a fresh
            key for each run intent and keeps it in this hidden field, so a
            transport retry of the same submitted FormData reuses the exact
            same key while a new submit gets a distinct key. The confirm
            intent does not run the agent and never uses the key.
          */}
          <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
          <Field
            label="Bạn muốn đi đâu, làm gì?"
            hint="Tối đa 2000 ký tự."
            error={fieldErrors("prompt")}
          >
            <Textarea
              name="prompt"
              required
              rows={3}
              maxLength={2000}
              defaultValue={state.values.prompt}
              placeholder="Một ngày bảo tàng và quán cà phê ở Quận 1, khoảng 4 tiếng."
              aria-invalid={fieldErrors("prompt") !== undefined}
            />
          </Field>

          <Field label="Ngày đi" error={fieldErrors("date")}>
            <Input
              type="date"
              name="date"
              required
              min={today}
              defaultValue={
                state.values.date === "" ? today : state.values.date
              }
              aria-invalid={fieldErrors("date") !== undefined}
            />
          </Field>

          <div className="grid grid-cols-2 gap-4">
            <Field label="Từ giờ" error={fieldErrors("hoursFrom")}>
              <Input
                type="time"
                name="hoursFrom"
                required
                defaultValue={state.values.hoursFrom}
                aria-invalid={fieldErrors("hoursFrom") !== undefined}
              />
            </Field>

            <Field label="Đến giờ" error={fieldErrors("hoursTo")}>
              <Input
                type="time"
                name="hoursTo"
                required
                defaultValue={state.values.hoursTo}
                aria-invalid={fieldErrors("hoursTo") !== undefined}
              />
            </Field>
          </div>

          <Field
            label="Điểm xuất phát"
            hint={
              places.length > 0
                ? "Địa điểm bạn bắt đầu mỗi ngày."
                : "Không tải được danh sách địa điểm. Nhập id địa điểm (ví dụ p001)."
            }
            error={fieldErrors("startingPoint")}
          >
            {places.length > 0 ? (
              <Select
                name="startingPoint"
                required
                defaultValue={state.values.startingPoint}
                aria-invalid={fieldErrors("startingPoint") !== undefined}
              >
                <option value="" disabled>
                  Chọn địa điểm xuất phát
                </option>
                {places.map((place) => (
                  <option key={place.id} value={place.id}>
                    {place.name} · {place.district}
                  </option>
                ))}
              </Select>
            ) : (
              <Input
                type="text"
                name="startingPoint"
                required
                maxLength={200}
                defaultValue={state.values.startingPoint}
                placeholder="p001"
                aria-invalid={fieldErrors("startingPoint") !== undefined}
              />
            )}
          </Field>

          <Field
            label="Nhóm"
            hint="Lịch trình luôn thuộc về một nhóm. Chọn nhóm ở trang Nhóm nếu chưa có."
            error={fieldErrors("groupId")}
          >
            {groups.length === 0 ? (
              <p className="rounded-md border border-dashed border-border px-3 py-2 text-sm text-muted-foreground">
                Bạn chưa ở trong nhóm nào.{" "}
                <Link href="/groups" className="underline">
                  Tạo hoặc tham gia một nhóm
                </Link>{" "}
                trước.
              </p>
            ) : (
              <Select
                name="groupId"
                required
                defaultValue={
                  choice.status === "selected" ? choice.group.id : ""
                }
                aria-invalid={fieldErrors("groupId") !== undefined}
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
            )}
          </Field>

          {choice.status === "stale" && (
            <p className="text-xs text-warning">
              Nhóm đang chọn không còn trong danh sách của bạn. Hãy chọn lại.
            </p>
          )}

          <div className="mt-1 flex flex-col gap-2 border-t border-border/70 pt-4">
            <SubmitButton
              pendingLabel="Đang lập lịch trình…"
              className="self-start"
            >
              Tạo lịch trình nháp
            </SubmitButton>
            <p className="text-xs text-muted-foreground">
              Kết quả là bản nháp riêng của bạn. Chưa ai khác trong nhóm thấy
              được cho tới khi bạn bấm Lưu.
            </p>
          </div>

          {pending && <Waiting intent={pendingIntent} />}

          {state.awaitingConfirmation && state.draft !== null && (
            <Confirmation state={state} pending={pending} />
          )}
        </form>
      </Card>

      <p className="mt-6 text-sm">
        <Link href="/" className="underline">
          Về trang chủ
        </Link>
      </p>
    </>
  );
}

/**
 * The wait while the request runs.
 *
 * It says only what is known: the request was sent, the backend bounds a run
 * at 90 seconds, and nothing needs to be done meanwhile. No percentage and no
 * step names, because the backend reports neither while it works. The form
 * stays visible and keeps its values, so nothing typed is lost if the request
 * fails.
 */
function Waiting({ intent }: { intent: "run" | "confirm" }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-col gap-2 rounded-md border border-border bg-surface-muted/60 px-4 py-3"
    >
      <p className="flex items-center gap-2 text-sm font-medium text-foreground">
        <Spinner />
        {intent === "confirm" ? "Đang mở bản nháp…" : "Đang tạo lịch trình…"}
      </p>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {intent === "confirm"
          ? "Lịch trình vừa xem đang được lưu thành bản nháp riêng của bạn."
          : `Agent đang chọn điểm dừng và xếp giờ cho chuyến đi của bạn. Việc này có thể mất tới khoảng ${PLANNING_TIMEOUT_SECONDS} giây.`}{" "}
        Bạn không cần làm gì cả: đừng tải lại trang và đừng gửi lại yêu cầu.
      </p>
    </div>
  );
}

/** The general error, the red limit stop, and the agent's amber warnings. */
function Errors({
  state,
  waiting,
}: {
  state: PlanFormState;
  waiting: boolean;
}) {
  const banner = limitAlertView(state);

  // While a request runs, the waiting panel speaks for the page: an old
  // banner above it would describe a previous attempt.
  if (waiting) {
    return null;
  }

  if (state.error === null && banner === null) {
    return null;
  }

  return (
    <div className="mb-4 flex flex-col gap-2">
      {state.error !== null && (
        <Alert tone={state.phase === "timed-out" ? "warning" : "error"}>
          {state.error}
        </Alert>
      )}

      {banner !== null && (
        <Alert
          tone={banner.reason !== null ? "error" : "warning"}
          title={banner.title}
        >
          {banner.reason !== null && (
            <p className="font-semibold">{banner.reason}</p>
          )}
          {banner.warnings.length > 0 && (
            <ul className="ml-4 list-disc">
              {banner.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}
        </Alert>
      )}
    </div>
  );
}

/**
 * The second, explicit submit of an incomplete draft.
 *
 * The draft is sent back in a hidden field so the plan is created from exactly
 * what the user just saw. It is not trusted because of that: `POST /plans`
 * validates the schedule again. The button carries `intent=confirm`, so the
 * primary button of the same form still starts a new run instead of quietly
 * storing a stale draft.
 */
function Confirmation({
  state,
  pending,
}: {
  state: PlanFormState;
  pending: boolean;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-md border border-warning/40 bg-warning/8 p-4">
      <p className="text-sm text-warning">
        Lịch trình này chưa được backend xác thực hết. Bạn vẫn có thể xem lại và
        sửa ở bước sau, nhưng đừng coi là đã hoàn chỉnh.
      </p>

      <input
        type="hidden"
        name="draft"
        key={JSON.stringify(state.draft)}
        defaultValue={JSON.stringify(state.draft)}
      />
      {/* The real run id of the draft, so a confirmed draft stays correlated. */}
      {state.runId !== null && (
        <input type="hidden" name="runId" value={state.runId} />
      )}

      <SubmitButton
        variant="secondary"
        name="intent"
        value="confirm"
        disabled={pending}
        pendingLabel="Đang mở bản nháp…"
        className="self-start"
      >
        Vẫn dùng bản nháp này
      </SubmitButton>
    </div>
  );
}
