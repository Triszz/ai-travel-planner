"use client";

import Link from "next/link";
import { useEffect } from "react";

import { Button } from "../components/ui/button";

/**
 * The error boundary of the whole app below the root layout.
 *
 * A rendering error in any page lands here instead of a blank screen. The
 * technical message stays in the server log: the user sees a Vietnamese
 * sentence and a way to retry, and nothing about the stack.
 */
export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // The only place the real error is still available.
    console.error(error);
  }, [error]);

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-16">
      <div className="rounded-lg border border-danger/40 bg-surface p-8 text-center shadow-soft">
        <h1 className="text-xl font-semibold text-danger">Đã có lỗi xảy ra</h1>
        <p className="mx-auto mt-2 max-w-md text-sm text-muted-foreground">
          Trang này không tải được. Thử lại, hoặc quay về trang chủ nếu lỗi vẫn
          còn.
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <Button variant="secondary" onClick={() => reset()}>
            Thử lại
          </Button>
          <Link href="/">
            <Button variant="ghost">Về trang chủ</Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
