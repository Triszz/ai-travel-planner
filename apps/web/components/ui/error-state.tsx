import Link from "next/link";

import { Button } from "./button";

/**
 * The error view of a page or a section.
 *
 * It never shows the raw error: the API's detail is already safe, but a
 * network failure or a bug is not, so the caller passes a message it chose and
 * the technical text stays in the server log.
 */
export function ErrorState({
  title = "Không tải được nội dung",
  description,
  retry,
  homeHref = "/",
}: {
  title?: string;
  description: string;
  /** Rendered as a "Thử lại" button when the page can re-run the request. */
  retry?: () => Promise<void>;
  homeHref?: string;
}) {
  return (
    <div className="rounded-lg border border-danger/40 bg-surface p-10 text-center shadow-soft">
      <h1 className="font-display text-xl font-semibold text-danger">
        {title}
      </h1>
      <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-muted-foreground">
        {description}
      </p>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        {retry !== undefined && (
          <form action={retry}>
            <Button type="submit" variant="secondary">
              Thử lại
            </Button>
          </form>
        )}
        <Link href={homeHref}>
          <Button variant="ghost">Về trang chủ</Button>
        </Link>
      </div>
    </div>
  );
}
