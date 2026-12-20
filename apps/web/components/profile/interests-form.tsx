"use client";

import { useActionState, useState } from "react";

import { Alert } from "../ui/alert";
import { SubmitButton } from "../ui/submit-button";
import {
  initialProfileFormState,
  INTERESTS,
  MAX_INTERESTS,
  validateInterests,
} from "../../lib/profile-form";
import type { ProfileFormState } from "../../lib/profile-form";

/**
 * The interest checkboxes.
 *
 * The selection is a set of values, not a field, so the form sends the chosen
 * interests under one repeated name and the action reads them with getAll.
 * Nothing here identifies the member: the API takes the caller from the
 * token, so this form can only ever edit the signed-in member's profile.
 */
export function InterestsForm({
  action,
  selected,
}: {
  action: (
    state: ProfileFormState,
    formData: FormData,
  ) => Promise<ProfileFormState>;
  selected: readonly string[];
}) {
  const [state, formAction, pending] = useActionState(
    action,
    initialProfileFormState(selected),
  );
  const [chosen, setChosen] = useState<readonly string[]>(selected);
  const [lastState, setLastState] = useState(state);

  // The action is the authority on what is stored: when it returns, the boxes
  // show the saved value, not whatever was clicked before it. Adjusting during
  // render (React's own pattern) keeps the two in step without an effect.
  if (lastState !== state) {
    setLastState(state);
    setChosen(state.selected);
  }

  const clientProblem = validateInterests(chosen);
  const atLimit = chosen.length >= MAX_INTERESTS;

  function toggle(value: string, checked: boolean) {
    setChosen((current) =>
      checked
        ? [...current, value]
        : current.filter((entry) => entry !== value),
    );
  }

  return (
    <form action={formAction} className="flex flex-col gap-3">
      {state.error !== null && <Alert tone="error">{state.error}</Alert>}
      {state.saved && state.error === null && (
        <Alert tone="success">Đã lưu sở thích của bạn.</Alert>
      )}
      {state.fieldError !== null && (
        <Alert tone="error">{state.fieldError}</Alert>
      )}
      {clientProblem !== null && clientProblem !== state.fieldError && (
        <Alert tone="error">{clientProblem}</Alert>
      )}

      <fieldset>
        <legend>
          Sở thích ({chosen.length}/{MAX_INTERESTS})
        </legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {INTERESTS.map((interest) => {
            const checked = chosen.includes(interest.value);
            // At the cap, only unchecking is possible.
            const disabled = !checked && atLimit;

            return (
              <label key={interest.value} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  name="interests"
                  value={interest.value}
                  checked={checked}
                  disabled={disabled}
                  onChange={(event) =>
                    toggle(interest.value, event.target.checked)
                  }
                />
                {interest.label}
              </label>
            );
          })}
        </div>
      </fieldset>

      <div>
        <SubmitButton
          pendingLabel="Đang lưu…"
          disabled={pending || clientProblem !== null}
        >
          Lưu sở thích
        </SubmitButton>
      </div>
    </form>
  );
}
