import { cn } from "../../lib/cn";

/**
 * A skeleton block shown while a section is loading.
 *
 * It is decorative: the container that renders it carries `aria-busy`, so a
 * screen reader hears "busy" once instead of every placeholder.
 */
export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn("animate-pulse rounded-md bg-surface-muted", className)}
    />
  );
}
