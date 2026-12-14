import type { HTMLAttributes } from "react";

import { cn } from "../../lib/cn";

/**
 * A raised paper panel.
 *
 * The border is warm and the shadow is soft, so cards read as stacked sheets
 * rather than as floating SaaS widgets. `CardHeader` keeps the same title
 * markup every section already uses.
 */
export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "rounded-lg border border-border bg-surface p-5 shadow-soft",
        className,
      )}
      {...props}
    />
  );
}

export function CardHeader({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
      <div>
        <h2 className="font-display text-base font-semibold text-foreground">
          {title}
        </h2>
        {description !== undefined && (
          <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {action}
    </div>
  );
}
