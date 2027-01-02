/**
 * The group forms: their values, their state and the checks both sides share.
 *
 * The types live outside the actions so the server action and the client form
 * can agree on them without importing each other. The checks are pure and run
 * in the browser, for an immediate Vietnamese message, and again in the action,
 * because an action is reachable by a direct POST. The API validates
 * everything again: these only avoid a round trip.
 */

/** The largest amount the API accepts anywhere in a group (1 billion VND). */
export const MAX_AMOUNT_VND = 1_000_000_000;

export interface GroupFormValues {
  readonly name: string;
  readonly totalBudgetVnd: string;
}

export interface GroupFormState {
  readonly values: GroupFormValues;
  readonly fieldErrors: Partial<Record<keyof GroupFormValues, string>>;
  readonly error: string | null;
}

export function initialGroupFormState(
  values: Partial<GroupFormValues> = {},
): GroupFormState {
  return {
    values: {
      name: values.name ?? "",
      totalBudgetVnd: values.totalBudgetVnd ?? "",
    },
    fieldErrors: {},
    error: null,
  };
}

/** A whole number of VND in `1..MAX_AMOUNT_VND`, written as digits only. */
export function amountProblem(value: string, minimum: number): string | null {
  if (value.trim() === "") {
    return "Nhập số tiền.";
  }

  if (!/^\d+$/.test(value.trim())) {
    return "Số tiền phải là số nguyên VND, không dấu chấm hay chữ.";
  }

  const amount = Number(value);

  if (!Number.isSafeInteger(amount) || amount < minimum) {
    return minimum === 0 ? "Số tiền không được âm." : "Số tiền phải lớn hơn 0.";
  }

  if (amount > MAX_AMOUNT_VND) {
    return `Số tiền tối đa là ${MAX_AMOUNT_VND.toLocaleString("vi-VN")}đ.`;
  }

  return null;
}

export function validateGroupForm(
  values: GroupFormValues,
): Partial<Record<keyof GroupFormValues, string>> {
  const errors: Partial<Record<keyof GroupFormValues, string>> = {};
  const name = values.name.trim();

  if (name === "") {
    errors.name = "Nhập tên nhóm.";
  } else if (Array.from(name).length > 80) {
    errors.name = "Tên nhóm tối đa 80 ký tự.";
  }

  const total = amountProblem(values.totalBudgetVnd, 1);

  if (total !== null) {
    errors.totalBudgetVnd = total;
  }

  return errors;
}

/** The invite form's state: the secret is shown once, from here. */
export interface InviteFormState {
  readonly status: "idle" | "created" | "failed";
  readonly inviteId?: string;
  /** The secret, shown once. Never logged, never put in a URL. */
  readonly token?: string;
  readonly expiresAt?: string;
  readonly error?: string;
}

export const initialInviteFormState: InviteFormState = { status: "idle" };

export interface CapFormState {
  /** What the user typed, echoed back on an error. */
  readonly value: string;
  readonly fieldError: string | null;
  readonly error: string | null;
  readonly saved: boolean;
  readonly message: string | null;
}

export function initialCapFormState(value = ""): CapFormState {
  return { value, fieldError: null, error: null, saved: false, message: null };
}

/**
 * The problem with a cap field, or `null`.
 *
 * An empty field clears the cap (`null` is a real value in the API: the
 * member has set no cap), and `0` is a real cap, not "no cap".
 */
export function validateCap(value: string): string | null {
  if (value.trim() === "") {
    return null;
  }

  return amountProblem(value, 0);
}
