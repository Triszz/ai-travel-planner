/**
 * The planning form: its values, its state and the checks both sides share.
 *
 * The type lives outside the action so the server action and the client form
 * can agree on it without importing each other. `validatePlanForm` is pure and
 * imported by both: the browser gets an immediate Vietnamese message, and the
 * action repeats the check because it is reachable by a direct POST.
 *
 * These checks never replace the backend's: the API validates the prompt, the
 * date and the group again.
 */

import type { Schedule } from "./api";
import { amountProblem } from "./group-form";
import { isIsoDate, isValidUuid } from "./validation";

export interface PlanFormValues {
  readonly prompt: string;
  readonly date: string;
  /** The group of the trip, or "" for an individual one. */
  readonly groupId: string;
  /** The budget of an individual trip, as typed. Ignored with a group. */
  readonly amountVnd: string;
  /** Clock time `HH:MM`, Vietnam local time: the day's window. */
  readonly hoursFrom: string;
  readonly hoursTo: string;
  /** The place id every day starts from. */
  readonly startingPoint: string;
  /**
   * The id of the measured request this form belongs to.
   *
   * It is minted when the planning page opens (one request per page open) and
   * carried in a hidden field through every round-trip of the form, so the
   * draft and its edits keep one id and Save can be paired with the open. It
   * is empty when the page could not open a request, in which case nothing is
   * measured rather than something being measured wrongly.
   */
  readonly requestId: string;
  /**
   * The mode of that request: `agent` on this page, `manual` on the manual one.
   *
   * It travels with the id so the backend receives both together, and it is
   * re-checked there: a client can only echo what it was given.
   */
  readonly mode: string;
}

export type PlanField = keyof PlanFormValues;

/**
 * Where the last request ended.
 *
 * `idle` is a validation-only answer (nothing was sent), `incomplete` is a run
 * that came back with a draft the backend did not fully validate, and
 * `timed-out` is its own case because the run may have finished on the server:
 * it must not invite a retry. The two transient states, submitting and waiting,
 * are not stored here: they belong to the pending flag of the form.
 */
export type PlanPhase = "idle" | "failed" | "timed-out" | "incomplete";

export interface PlanFormState {
  /** What the user typed, echoed back so nothing is lost on an error. */
  readonly values: PlanFormValues;
  /** One Vietnamese sentence per invalid field. */
  readonly fieldErrors: Partial<Record<PlanField, string>>;
  /** A Vietnamese sentence about the request as a whole. */
  readonly error: string | null;
  /** How the last request ended, for the banner and its tone. */
  readonly phase: PlanPhase;
  /** The agent's own warnings, as the backend wrote them (English). */
  readonly warnings: readonly string[];
  /** Which agent limit stopped the run, when one did. */
  readonly limitReached: string | null;
  /** Whether the backend validated the draft with zero violations. */
  readonly validated: boolean;
  /**
   * A draft the run produced but that is not stored as a plan yet, because it
   * is incomplete or unvalidated and the user has not confirmed it.
   */
  readonly draft: Schedule | null;
  /** True when the user must confirm an incomplete draft before it is saved. */
  readonly awaitingConfirmation: boolean;
  /**
   * The id of the agent run that produced `draft`, when one did.
   *
   * It is kept so an incomplete draft that the user confirms still carries the
   * real run id to the report form. It is never generated here: a draft from a
   * run that reported none stays uncorrelated rather than looking linked.
   */
  readonly runId: string | null;
}

export function initialPlanFormState(
  values: Partial<PlanFormValues> = {},
): PlanFormState {
  return {
    values: {
      prompt: values.prompt ?? "",
      date: values.date ?? "",
      groupId: values.groupId ?? "",
      amountVnd: values.amountVnd ?? "",
      hoursFrom: values.hoursFrom ?? "09:00",
      hoursTo: values.hoursTo ?? "17:00",
      startingPoint: values.startingPoint ?? "",
      requestId: values.requestId ?? "",
      mode: values.mode ?? "",
    },
    fieldErrors: {},
    error: null,
    phase: "idle",
    warnings: [],
    limitReached: null,
    validated: false,
    draft: null,
    awaitingConfirmation: false,
    runId: null,
  };
}

/**
 * The per-field problems of the form, or an empty object when it is valid.
 *
 * `today` is passed in (Vietnam's date, see `todayInVietnam`) so the function
 * stays pure and the server and the browser cannot disagree about "today"
 * because of their own time zone.
 */
export function validatePlanForm(
  values: PlanFormValues,
  today: string,
): Partial<Record<PlanField, string>> {
  const errors: Partial<Record<PlanField, string>> = {};
  const prompt = values.prompt.trim();

  if (prompt === "") {
    errors.prompt = "Hãy mô tả chuyến đi bạn muốn lập.";
  } else if (prompt.length > 2000) {
    errors.prompt = "Mô tả tối đa 2000 ký tự.";
  }

  if (values.date === "") {
    errors.date = "Chọn ngày đi.";
  } else if (!isIsoDate(values.date)) {
    errors.date = "Ngày đi không hợp lệ.";
  } else if (values.date < today) {
    errors.date = "Ngày đi không được trước hôm nay.";
  }

  const groupId = values.groupId.trim();

  // A group trip is limited by the group budget; an individual one needs its
  // own amount, and the backend rejects a request that carries both.
  if (groupId === "") {
    const amount = amountProblem(values.amountVnd, 0);

    if (amount !== null) {
      errors.amountVnd = amount;
    }
  } else if (!isValidUuid(groupId)) {
    errors.groupId =
      "Chọn một nhóm trong danh sách nhóm của bạn, không dán id lạ.";
  }

  // The window and the start are required by the backend: the M6 rules cannot
  // check the first travel leg or the requested hours without them.
  if (!/^\d{2}:\d{2}$/.test(values.hoursFrom)) {
    errors.hoursFrom = "Giờ bắt đầu phải có dạng HH:MM.";
  }

  if (!/^\d{2}:\d{2}$/.test(values.hoursTo)) {
    errors.hoursTo = "Giờ kết thúc phải có dạng HH:MM.";
  } else if (values.hoursTo <= values.hoursFrom) {
    errors.hoursTo = "Giờ kết thúc phải sau giờ bắt đầu.";
  }

  if (values.startingPoint.trim() === "") {
    errors.startingPoint = "Chọn điểm xuất phát.";
  }

  return errors;
}

/** A short Vietnamese reason for the agent limit that stopped a run. */
export function limitSummary(limitReached: string | null): string | null {
  switch (limitReached) {
    case "TIMEOUT":
      return "Agent đã hết thời gian 90 giây.";
    case "TOOL_CALLS":
      return "Agent đã dùng hết 12 lượt gọi công cụ.";
    case "REPAIR_ROUNDS":
      return "Agent đã dùng hết 2 vòng sửa lỗi.";
    case "SPEND_CAP":
      return "Agent đã đạt tới giới hạn chi phí của lần chạy.";
    default:
      return null;
  }
}

/**
 * The red limit-stop treatment of the planning form, shared by the component
 * and its regression tests.
 *
 * `error` is the existing red `Alert` tone: PA#6 F4 asks for a red warning when
 * a limit stops the run, distinct from the amber tone of ordinary warnings.
 * The limit reason is written in text as well as carried by colour, so screen
 * readers and colour-blind users get the same information.
 */
export function limitAlertView(state: PlanFormState): {
  readonly title: string;
  readonly reason: string | null;
  readonly warnings: readonly string[];
} | null {
  const reason = limitSummary(state.limitReached);

  if (reason === null && state.warnings.length === 0) {
    return null;
  }

  return {
    title:
      reason !== null
        ? "Agent đã dừng vì chạm giới hạn — bản nháp tốt nhất được giữ lại"
        : "Agent chưa hoàn tất lịch trình",
    reason,
    warnings: state.warnings,
  };
}
