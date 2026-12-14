"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import type { FormEvent } from "react";

import { Alert } from "../ui/alert";
import { Card } from "../ui/card";
import { Field } from "../ui/field";
import { Input, Textarea } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { SubmitButton } from "../ui/submit-button";
import { PLANNING_TIMEOUT_SECONDS } from "../../lib/constants";
import {
  initialPlanFormState,
  limitSummary,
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
 * Two submits share the form. The first starts the run. If the run comes back
 * incomplete, the returned state carries its draft and a second, explicit
 * button appears: an unvalidated schedule is never stored on its own.
 */
export function PlanningForm({
  action,
  today,
}: {
  action: (state: PlanFormState, formData: FormData) => Promise<PlanFormState>;
  today: string;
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
   * Stops the submit when a field is invalid.
   *
   * Nothing is lost: the inputs are uncontrolled, so their DOM values stay
   * exactly as typed, and the server state keeps the same values as well.
   */
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    const data = new FormData(event.currentTarget);
    const submitter = (event.nativeEvent as SubmitEvent).submitter;

    setPendingIntent(
      submitter instanceof HTMLButtonElement && submitter.value === "confirm"
        ? "confirm"
        : "run",
    );

    const errors = validatePlanForm(
      {
        prompt: String(data.get("prompt") ?? ""),
        date: String(data.get("date") ?? ""),
        groupId: String(data.get("groupId") ?? ""),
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

          <Field
            label="Nhóm"
            hint="Lịch trình luôn thuộc về một nhóm. Dán id nhóm (UUID) mà bạn là thành viên đang hoạt động."
            error={fieldErrors("groupId")}
          >
            <Input
              type="text"
              name="groupId"
              required
              defaultValue={state.values.groupId}
              placeholder="3f2b1c9e-8a4d-4c1b-9e7f-2d6a5b8c1e04"
              aria-invalid={fieldErrors("groupId") !== undefined}
            />
          </Field>

          <GroupHelp />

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

/** The general error, and the agent's warnings with their limit. */
function Errors({
  state,
  waiting,
}: {
  state: PlanFormState;
  waiting: boolean;
}) {
  const limit = limitSummary(state.limitReached);

  // While a request runs, the waiting panel speaks for the page: an old
  // banner above it would describe a previous attempt.
  if (waiting) {
    return null;
  }

  if (state.error === null && state.warnings.length === 0 && limit === null) {
    return null;
  }

  return (
    <div className="mb-4 flex flex-col gap-2">
      {state.error !== null && (
        <Alert tone={state.phase === "timed-out" ? "warning" : "error"}>
          {state.error}
        </Alert>
      )}

      {(state.warnings.length > 0 || limit !== null) && (
        <Alert tone="warning" title="Agent chưa hoàn tất lịch trình">
          {limit !== null && <p>{limit}</p>}
          {state.warnings.length > 0 && (
            <ul className="ml-4 list-disc">
              {state.warnings.map((warning) => (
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

/**
 * How to find a group id.
 *
 * There is no group list endpoint yet, so the form cannot offer a dropdown.
 * It says where the id comes from instead of pretending to know the user's
 * groups.
 */
function GroupHelp() {
  return (
    <div className="rounded-md border border-border bg-surface-muted/60 px-4 py-3 text-xs leading-relaxed text-muted-foreground">
      <p className="font-medium text-foreground">Lấy id nhóm ở đâu?</p>
      <p className="mt-1">
        Id nhóm là một UUID, ví dụ <code>3f2b1c9e-…</code>. Nó nằm trong địa chỉ
        trang nhóm của bạn (<code>/groups/&lt;id&gt;</code>), hoặc trong link
        mời mà chủ nhóm gửi. Hiện chưa có danh sách nhóm để chọn, nên hãy dán id
        vào ô trên.
      </p>
      <p className="mt-1">
        Nếu bạn có link mời, hãy mở nó để tham gia nhóm trước.
      </p>
    </div>
  );
}
