/**
 * The Manual Mode form: its values and the state its action returns.
 *
 * It lives outside the action so the client form and the server action agree
 * on the shape without importing each other, like `plan-form.ts` does for the
 * agent form.
 */

export interface ManualValues {
  /** The day the plan is made for, `YYYY-MM-DD`. */
  readonly date: string;
  readonly groupId: string;
}

export type ManualField = keyof ManualValues;

export interface ManualFormState {
  readonly values: ManualValues;
  readonly fieldErrors: Partial<Record<ManualField, string>>;
  /** A Vietnamese sentence about the request as a whole. */
  readonly error: string | null;
  /** Structural problems of the schedule, listed rather than fixed. */
  readonly problems: readonly string[];
  readonly phase: "idle" | "failed";
}

export function initialManualState(
  values: Partial<ManualValues> = {},
): ManualFormState {
  return {
    values: { date: values.date ?? "", groupId: values.groupId ?? "" },
    fieldErrors: {},
    error: null,
    problems: [],
    phase: "idle",
  };
}
