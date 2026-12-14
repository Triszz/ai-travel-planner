import type { ReactNode } from "react";

import { cn } from "../../lib/cn";

export type AlertTone = "error" | "warning" | "info" | "success";

const TONES: Record<AlertTone, string> = {
  error: "border-danger/40 bg-danger/8 text-danger",
  warning: "border-warning/40 bg-warning/8 text-warning",
  info: "border-info/40 bg-info/8 text-info",
  success: "border-success/40 bg-success/8 text-success",
};

/**
 * A message about the state of the page.
 *
 * Every tone is an alert except `success`, which is a status: an error needs
 * the reader's attention, a confirmation does not.
 */
export function Alert({
  tone = "error",
  title,
  children,
  className,
}: {
  tone?: AlertTone;
  title?: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      role={tone === "success" ? "status" : "alert"}
      className={cn(
        "rounded-md border px-4 py-3 text-sm leading-relaxed",
        TONES[tone],
        className,
      )}
    >
      {title !== undefined && <p className="font-semibold">{title}</p>}
      {children !== undefined && (
        <div className={cn(title !== undefined && "mt-1")}>{children}</div>
      )}
    </div>
  );
}
