"use client";

import { useFormStatus } from "react-dom";

import { Button } from "./button";
import type { ButtonProps } from "./button";
import { Spinner } from "./spinner";

/**
 * A submit button that knows whether its form is submitting.
 *
 * It must be a client component because `useFormStatus` reads the state of the
 * enclosing form, and it must be a child of that form. The label stays the
 * same while it waits, with a spinner and a disabled state, so a slow request
 * (an agent run can take 90 seconds) cannot be submitted twice.
 */
export function SubmitButton({
  pendingLabel,
  children,
  disabled,
  ...props
}: ButtonProps & { pendingLabel?: string }) {
  const { pending } = useFormStatus();

  return (
    <Button
      type="submit"
      disabled={pending || disabled}
      aria-busy={pending}
      {...props}
    >
      {pending && <Spinner />}
      {pending ? (pendingLabel ?? children) : children}
    </Button>
  );
}
