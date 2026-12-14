import { Skeleton } from "../components/ui/skeleton";

/**
 * The loading view of a route.
 *
 * Shown while a page's data is still streaming in, so a navigation never
 * looks like a frozen click. The shape is deliberately generic: a title and a
 * few blocks, close enough to any page of this app.
 */
export default function Loading() {
  return (
    <div
      aria-busy="true"
      aria-live="polite"
      className="mx-auto w-full max-w-5xl px-4 py-8"
    >
      <span className="sr-only">Đang tải…</span>
      <Skeleton className="h-8 w-64" />
      <Skeleton className="mt-3 h-4 w-full max-w-md" />
      <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <Skeleton key={index} className="h-40" />
        ))}
      </div>
    </div>
  );
}
