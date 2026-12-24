import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import {
  ApiError,
  getProblemReportRunLog,
  type ReporterRunLogResponse,
} from "../../../../lib/api";
import { instantUtc, NO_SAMPLE } from "../../../../lib/observability-format";
import { getAccessToken } from "../../../../lib/session";
import { Badge } from "../../../../components/ui/badge";
import { Card, CardHeader } from "../../../../components/ui/card";
import { EmptyState } from "../../../../components/ui/state-message";

export const metadata: Metadata = {
  title: "Log của lượt chạy",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

/**
 * The safe log of the run one of the reporter's own reports points at.
 *
 * This is not the operator dashboard. It shows what the backend's derived
 * trace can honestly say about the member's own run: no raw event objects, no
 * prompt, no model output, no tool result. The API decides who may read it from
 * the token, and answers not-found for another member's report or run, so this
 * page has nothing to authorize itself.
 */
export default async function ProblemReportRunLogPage({
  params,
}: {
  params: Promise<{ reportId: string }>;
}) {
  const { reportId } = await params;
  const token = await getAccessToken();

  if (token === null) {
    redirect(
      `/login?next=${encodeURIComponent(`/problem-reports/${reportId}/run-log`)}`,
    );
  }

  let view: ReporterRunLogResponse | null = null;
  let failure: ApiError | null = null;

  try {
    view = await getProblemReportRunLog(token, reportId);
  } catch (error) {
    if (error instanceof ApiError) {
      failure = error;
    } else {
      throw error;
    }
  }

  if (failure !== null) {
    // 404 covers an unknown report, another member's report and a run the
    // caller does not own: the page says one thing, because the API does.
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-8">
        <EmptyState
          title={
            failure.status === 404
              ? "Không có log để xem"
              : "Không đọc được log của lượt chạy"
          }
          description={
            failure.status === 404
              ? "Báo cáo này không gắn lượt chạy nào, hoặc lượt chạy đó không phải của bạn."
              : "Máy chủ không trả về log của lượt chạy này. Vui lòng thử lại sau."
          }
          action={
            <Link
              href="/problem-reports"
              className="text-sm font-medium text-primary underline"
            >
              Về báo cáo của tôi
            </Link>
          }
        />
      </div>
    );
  }

  if (view === null) {
    return null;
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <header className="mb-6 border-b border-border/70 pb-5">
        <p className="eyebrow">Báo cáo của tôi · chỉ đọc</p>
        <h1 className="display-title mt-2 break-all text-2xl">
          Log của lượt chạy {view.runId}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {view.total} sự kiện{view.truncated ? " (đã cắt bớt)" : ""} · cập nhật
          lần cuối {instantUtc(view.dataUpdatedAt)} · UTC
        </p>
        <p className="mt-2 text-sm">
          <Link href="/problem-reports" className="underline">
            ← Báo cáo của tôi
          </Link>
        </p>
      </header>

      {!view.sourceAvailable && (
        <div className="mb-4 rounded-md border border-warning/40 bg-warning/8 px-4 py-3 text-sm text-warning">
          Nguồn telemetry không đọc được. Chỉ những sự kiện còn lưu mới hiện ở
          đây.
        </div>
      )}

      <Card>
        <CardHeader
          title="Tổng quan"
          description="Chỉ những gì có trong sự kiện thật của lượt chạy này."
        />
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">
              Bắt đầu
            </dt>
            <dd className="mt-1 font-mono text-xs">
              {instantUtc(view.startedAt)}
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">
              Kết thúc
            </dt>
            <dd className="mt-1 font-mono text-xs">
              {instantUtc(view.terminatedAt)}
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">
              Kết quả
            </dt>
            <dd className="mt-1 font-mono text-xs">
              {view.terminalOutcome ?? NO_SAMPLE}
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">
              Thời lượng
            </dt>
            <dd className="mt-1 font-mono text-xs">
              {view.durationMs === null
                ? NO_SAMPLE
                : `${(view.durationMs / 1000).toFixed(2)} giây`}
            </dd>
          </div>
        </dl>
      </Card>

      <Card>
        <CardHeader
          title="Các bước theo thứ tự thời gian"
          description="Mỗi dòng là một sự kiện đã ghi; không có mốc thời gian nào được suy ra."
        />
        {view.steps.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Không còn sự kiện nào của lượt chạy này.
          </p>
        ) : (
          <ol className="flex flex-col gap-2">
            {view.steps.map((step) => (
              <li
                key={step.index}
                className="rounded-md border border-border bg-surface-muted/30 px-3 py-2"
              >
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="w-6 shrink-0 text-right font-mono text-xs text-muted-foreground">
                    {step.index}
                  </span>
                  <Badge tone="neutral">{step.kind}</Badge>
                  <span className="font-mono text-xs">{step.eventName}</span>
                  {step.name !== null && (
                    <span className="font-medium">{step.name}</span>
                  )}
                  {step.status !== null && (
                    <Badge tone="neutral">{step.status}</Badge>
                  )}
                  {step.durationMs !== null && (
                    <span className="tabular-nums text-xs text-muted-foreground">
                      {step.durationMs} ms
                    </span>
                  )}
                  {step.unmatchedStart && (
                    <Badge tone="warning">chưa có kết thúc</Badge>
                  )}
                </div>
                <p className="mt-1 pl-8 font-mono text-xs text-muted-foreground">
                  {instantUtc(step.timestamp)}
                  {step.ruleCodes === null ? "" : ` · luật: ${step.ruleCodes}`}
                  {step.violationCount === null
                    ? ""
                    : ` · ${step.violationCount} lỗi`}
                  {step.limit === null ? "" : ` · giới hạn: ${step.limit}`}
                </p>
              </li>
            ))}
          </ol>
        )}
      </Card>

      <Card>
        <CardHeader
          title="Điều log này không cho biết"
          description="Nói thẳng thay vì điền vào chỗ trống."
        />
        <ul className="flex list-disc flex-col gap-2 pl-5 text-sm text-muted-foreground">
          {view.limitations.map((limitation) => (
            <li key={limitation}>{limitation}</li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
