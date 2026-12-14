import type { ReactNode } from "react";

import { cn } from "../../lib/cn";

/**
 * The shared frame of the "nothing here" screens.
 *
 * Empty, not-found and unauthorized all read the same way: a heading, one
 * sentence of explanation and one way out. Only the words and the tone
 * differ, so they share one component instead of three near-identical pages.
 */
export function StateMessage({
  title,
  description,
  action,
  tone = "neutral",
  className,
}: {
  title: string;
  description: string;
  action?: ReactNode;
  tone?: "neutral" | "warning";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "rounded-lg border border-dashed border-border bg-surface/60 px-6 py-12 text-center",
        className,
      )}
    >
      <h1
        className={cn(
          "font-display text-xl font-semibold",
          tone === "warning" ? "text-warning" : "text-foreground",
        )}
      >
        {title}
      </h1>
      <p className="mx-auto mt-2 max-w-md text-sm text-muted-foreground">
        {description}
      </p>
      {action !== undefined && <div className="mt-5">{action}</div>}
    </div>
  );
}

/** Nothing matched, but the page itself worked. */
export function EmptyState({
  title = "Chưa có gì ở đây",
  description,
  action,
}: {
  title?: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <StateMessage title={title} description={description} action={action} />
  );
}

/** The resource does not exist, or the caller may not know that it does. */
export function NotFoundState({
  title = "Không tìm thấy",
  description,
  action,
}: {
  title?: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <StateMessage title={title} description={description} action={action} />
  );
}

/** The caller has no valid session, or is not allowed to be here. */
export function UnauthorizedState({
  title = "Bạn cần đăng nhập",
  description,
  action,
}: {
  title?: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <StateMessage
      title={title}
      description={description}
      action={action}
      tone="warning"
    />
  );
}
