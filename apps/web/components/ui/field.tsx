import type { ReactNode } from "react";

import { cn } from "../../lib/cn";

/**
 * A labelled form control.
 *
 * The label wraps the control, so the association needs no generated id, and
 * a hint or an error sits directly below the field it describes. The label is
 * a small uppercase kicker, which separates it from the value inside the field
 * and keeps a long form scannable.
 */
export function Field({
  label,
  hint,
  error,
  children,
  className,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={cn("flex flex-col gap-1.5 text-sm", className)}>
      <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {label}
      </span>
      {children}
      {hint !== undefined && (
        <span className="text-xs leading-relaxed text-muted-foreground">
          {hint}
        </span>
      )}
      {error !== undefined && (
        <span className="text-xs text-danger" role="alert">
          {error}
        </span>
      )}
    </label>
  );
}
