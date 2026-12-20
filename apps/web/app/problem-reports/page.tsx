import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import {
  ApiError,
  getProblemReports,
  problemCategoryLabel,
  PROBLEM_CATEGORY_OPTIONS,
} from "../../lib/api";
import type { ProblemReportListResponse } from "../../lib/api";
import { getAccessToken } from "../../lib/session";
import { formatDateTime } from "../../lib/format";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { EmptyState } from "../../components/ui/state-message";
import { ErrorState } from "../../components/ui/error-state";

export const metadata: Metadata = {
  title: "Báo cáo của tôi",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

/**
 * The member's own problem reports.
 *
 * Only the reporter's own reports are shown: the API resolves the member from
 * the token, so there is no id in the URL to change. The category filter is a
 * plain link, so the page needs no JavaScript to narrow the list.
 *
 * A report that came from an agent run shows its run id, which is the same id
 * the run log uses: that is the link from a report to the log of the run.
 */
export default async function ProblemReportsPage({
  searchParams,
}: {
  searchParams: Promise<{ category?: string }>;
}) {
  const { category } = await searchParams;
  const token = await getAccessToken();

  if (token === null) {
    redirect("/login?next=%2Fproblem-reports");
  }

  let list: ProblemReportListResponse;

  try {
    list = await getProblemReports(token, { category });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      redirect("/login?next=%2Fproblem-reports");
    }

    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-8">
        <ErrorState
          description="Danh sách báo cáo hiện không tải được. Vui lòng thử lại sau."
          homeHref="/places"
        />
      </div>
    );
  }

  const selected = category ?? "";

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <header className="mb-6 border-b border-border/70 pb-5">
        <p className="eyebrow">Tài khoản</p>
        <h1 className="display-title mt-2 text-3xl">Báo cáo của tôi</h1>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
          Những vấn đề bạn đã báo cáo về địa điểm: đóng cửa, sai giá, quá xa
          hoặc không phù hợp. Chỉ bạn thấy được danh sách này.
        </p>
      </header>

      <nav aria-label="Lọc theo loại" className="mb-5 flex flex-wrap gap-2">
        <Link href="/problem-reports">
          <Button variant={selected === "" ? "primary" : "secondary"}>
            Tất cả
          </Button>
        </Link>
        {PROBLEM_CATEGORY_OPTIONS.map((option) => (
          <Link
            key={option.value}
            href={`/problem-reports?category=${encodeURIComponent(option.value)}`}
          >
            <Button
              variant={selected === option.value ? "primary" : "secondary"}
            >
              {option.label}
            </Button>
          </Link>
        ))}
      </nav>

      {list.items.length === 0 ? (
        <EmptyState
          headingLevel={2}
          title="Chưa có báo cáo nào"
          description={
            selected === ""
              ? "Mở một địa điểm và dùng mục “Báo cáo vấn đề” khi có gì đó không đúng."
              : "Không có báo cáo nào thuộc loại này."
          }
          action={
            <Link href="/places">
              <Button variant="secondary">Tìm địa điểm</Button>
            </Link>
          }
        />
      ) : (
        <>
          <p className="mb-3 text-sm text-muted-foreground">
            {list.total} báo cáo
          </p>
          <ul className="flex flex-col gap-3">
            {list.items.map((entry) => (
              <li
                key={entry.id}
                className="rounded-lg border border-border bg-surface p-4 shadow-soft"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/places/${entry.placeId}`}
                    className="font-display text-base font-semibold text-foreground underline-offset-4 hover:underline"
                  >
                    {entry.placeName}
                  </Link>
                  <Badge tone="warning">
                    {problemCategoryLabel(entry.category)}
                  </Badge>
                  <span className="ml-auto text-xs text-muted-foreground">
                    {formatDateTime(entry.createdAt)}
                  </span>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-foreground/90">
                  {entry.detail}
                </p>
                {entry.runId === null ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Báo cáo từ trang địa điểm, không gắn lượt chạy nào.
                  </p>
                ) : (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Lượt chạy:{" "}
                    <code className="break-all font-mono">{entry.runId}</code>{" "}
                    <Link
                      href={`/observability/run?runId=${encodeURIComponent(entry.runId)}`}
                      className="underline underline-offset-2 hover:text-foreground"
                    >
                      xem log của lượt chạy
                    </Link>
                  </p>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
