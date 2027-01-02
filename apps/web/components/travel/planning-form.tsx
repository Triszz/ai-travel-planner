"use client";

import Link from "next/link";
import { startTransition, useActionState, useState } from "react";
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
 * The request has no `Idempotency-Key` in the contract: every submit starts a
 * new run, so the button stays disabled while one is pending.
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
  const [groupId, setGroupId] = useState(
    choice.status === "selected" ? choice.group.id : "",
  );

  /**
   * Checks the fields, then starts the action by hand.
   *
   * React resets a form after a form action, which would show another group
   * than the one selected exactly when an error asks the user to look again.
   */
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (pending) {
      return;
    }

    const data = new FormData(event.currentTarget);
    const errors = validatePlanForm(
      {
        prompt: String(data.get("prompt") ?? ""),
        date: String(data.get("date") ?? ""),
        groupId: String(data.get("groupId") ?? ""),
        amountVnd: String(data.get("amountVnd") ?? ""),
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

    if (Object.keys(errors).length === 0) {
      startTransition(() => {
        formAction(data);
      });
    }
  };

  // The local check runs first: it is the most recent one for this submit.
  const fieldErrors = (field: PlanField): string | undefined =>
    clientErrors[field] ?? state.fieldErrors[field];

  return (
    <>
      <Errors state={state} waiting={pending} />

      <Card>
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          {/*
            The measured request of this page open. Both values are hidden
            fields of the form, so a resubmit keeps the same id.
          */}
          <input type="hidden" name="requestId" value={requestId} />
          <input type="hidden" name="mode" value={mode} />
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
            label="Đi cùng ai?"
            hint="Đi theo nhóm thì dùng ngân sách của nhóm. Chỉ lịch trình của nhóm mới lưu và chia sẻ được."
            error={fieldErrors("groupId")}
          >
            <Select
              name="groupId"
              value={groupId}
              onChange={(event) => setGroupId(event.target.value)}
              aria-invalid={fieldErrors("groupId") !== undefined}
            >
              <option value="">Đi một mình</option>
              {groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name}
                </option>
              ))}
            </Select>
          </Field>

          {groupId === "" && (
            <Field
              label="Ngân sách của bạn (VND)"
              hint="Số nguyên, không dấu chấm. Ví dụ 500000."
              error={fieldErrors("amountVnd")}
            >
              <Input
                type="text"
                inputMode="numeric"
                name="amountVnd"
                required
                defaultValue={state.values.amountVnd}
                aria-invalid={fieldErrors("amountVnd") !== undefined}
              />
            </Field>
          )}

          {choice.status === "stale" && (
            <p className="text-xs text-warning">
              Nhóm đang chọn không còn trong danh sách của bạn. Hãy chọn lại.
            </p>
          )}

          <div className="mt-1 flex flex-col gap-2 border-t border-border/70 pt-4">
            <SubmitButton disabled={pending} className="self-start">
              {pending ? "Đang tìm địa điểm…" : "Tìm địa điểm"}
            </SubmitButton>
            <p className="text-xs text-muted-foreground">
              Bạn sẽ xem điểm và lý do của từng địa điểm rồi xác nhận trước khi
              lịch trình được tạo. Chưa ai khác trong nhóm thấy danh sách này.
            </p>
          </div>

          {pending && <Waiting />}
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
function Waiting() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-col gap-2 rounded-md border border-border bg-surface-muted/60 px-4 py-3"
    >
      <p className="flex items-center gap-2 text-sm font-medium text-foreground">
        <Spinner />
        Đang tìm địa điểm…
      </p>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Agent đang tìm và chấm điểm các địa điểm cho chuyến đi của bạn. Việc này
        có thể mất tới khoảng {PLANNING_TIMEOUT_SECONDS} giây. Bạn không cần làm
        gì cả: đừng tải lại trang và đừng gửi lại yêu cầu.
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
