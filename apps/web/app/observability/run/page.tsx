import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import {
  ApiError,
  getObservabilityRun,
  type RunLookupResponse,
} from "../../../lib/api";
import {
  count,
  duration,
  instantUtc,
  NO_SAMPLE,
  structureTone,
  usd,
} from "../../../lib/observability-format";
import { getAccessToken } from "../../../lib/session";
import { Badge } from "../../../components/ui/badge";
import { Card, CardHeader } from "../../../components/ui/card";
import {
  EmptyState,
  UnauthorizedState,
} from "../../../components/ui/state-message";

export const metadata: Metadata = {
  title: "Run",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

/**
 * One run: every event, and the trace.
 *
 * The trace is built by the backend from the run's own events. What it cannot
 * know (start times of completed spans, pairing of started and completed) is
 * listed as a limitation instead of being filled in.
 */
export default async function RunPage({
  searchParams,
}: {
  searchParams: Promise<{ runId?: string }>;
}) {
  const token = await getAccessToken();
  const { runId } = await searchParams;

  if (token === null) {
    redirect(
      `/login?next=${encodeURIComponent(`/observability/run${runId === undefined ? "" : `?runId=${runId}`}`)}`,
    );
  }

  if (runId === undefined || runId.trim() === "") {
    return (
      <EmptyState
        title="Chưa chọn run"
        description="Nhập một run id ở trang vận hành để xem các sự kiện của run đó."
        action={
          <Link
            href="/observability"
            className="text-sm font-medium text-primary underline"
          >
            Về bảng điều khiển
          </Link>
        }
      />
    );
  }

  let view: RunLookupResponse | null = null;
  let failure: ApiError | null = null;

  try {
    view = await getObservabilityRun(token, runId);
  } catch (error) {
    if (!(error instanceof ApiError)) {
      throw error;
    }

    failure = error;
  }

  if (failure !== null) {
    return (
      <UnauthorizedState
        title={
          failure.status === 400
            ? "Run id không hợp lệ"
            : failure.status === 403
              ? "Tài khoản này không được xem dữ liệu vận hành"
              : "Không đọc được run"
        }
        description={
          failure.status === 400
            ? "Run id chỉ gồm chữ, số và [_.:-], tối đa 64 ký tự."
            : failure.status === 403
              ? "Việc xem telemetry chỉ dành cho tài khoản vận hành đã được cấu hình."
              : "Máy chủ không trả về dữ liệu của run này."
        }
        action={
          <Link
            href="/observability"
            className="text-sm font-medium text-primary underline"
          >
            Về bảng điều khiển
          </Link>
        }
      />
    );
  }

  if (view === null) {
    return null;
  }

  return (
    <div className="flex flex-col gap-6">
      <header className="border-b border-border/70 pb-5">
        <p className="eyebrow">Vận hành · chỉ đọc</p>
        <h1 className="display-title mt-2 break-all text-3xl">
          Run {view.runId}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {view.total} sự kiện{view.truncated ? " (đã cắt bớt)" : ""} · cập nhật
          lần cuối {instantUtc(view.dataUpdatedAt)} · UTC
        </p>
        <p className="mt-2 text-sm">
          <Link href="/observability" className="underline">
            ← Bảng điều khiển
          </Link>
        </p>
      </header>

      {!view.source.available && (
        <div className="rounded-md border border-warning/40 bg-warning/8 px-4 py-3 text-sm text-warning">
          Nguồn telemetry không đọc được
          {view.source.error === null ? "" : ` (${view.source.error.code})`}.
        </div>
      )}

      <Card>
        <CardHeader
          title="Tổng quan"
          description="Chỉ những gì có trong sự kiện thật của run này."
        />
        <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">
              Bắt đầu
            </dt>
            <dd className="mt-1 font-mono text-xs">
              {instantUtc(view.trace.startedAt)}
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">
              Kết thúc
            </dt>
            <dd className="mt-1 font-mono text-xs">
              {instantUtc(view.trace.terminatedAt)}
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">
              Kết quả
            </dt>
            <dd className="mt-1 font-mono text-xs">
              {view.trace.terminalOutcome ?? NO_SAMPLE}
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">
              Thời lượng
            </dt>
            <dd className="mt-1 font-mono text-xs">
              {duration(view.trace.durationMs)}
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">
              Token vào / ra
            </dt>
            <dd className="mt-1 font-mono text-xs">
              {count(view.trace.usage.promptTokens)} /{" "}
              {count(view.trace.usage.completionTokens)}
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">
              Chi phí run
            </dt>
            <dd className="mt-1 font-mono text-xs">
              {usd(view.trace.usage.costMicros)}
              {view.trace.usage.unpricedModelCalls > 0
                ? ` (+${view.trace.usage.unpricedModelCalls} lời gọi chưa tính giá)`
                : ""}
            </dd>
          </div>
        </dl>
      </Card>

      <Card>
        <CardHeader
          title="Trace theo thứ tự thời gian"
          description="Mỗi dòng là một sự kiện đã ghi; không có mốc thời gian nào được suy ra."
        />
        <ol className="flex flex-col gap-2">
          {view.trace.steps.map((step) => (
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
                    {duration(step.durationMs)}
                  </span>
                )}
                {step.repairRound !== null && (
                  <Badge tone="accent">vòng {step.repairRound}</Badge>
                )}
                {step.limit !== null && (
                  <Badge tone="warning">{step.limit}</Badge>
                )}
                {step.totalTokens !== null && (
                  <span className="tabular-nums text-xs text-muted-foreground">
                    {step.promptTokens ?? "?"}→{step.completionTokens ?? "?"} ={" "}
                    {step.totalTokens} token
                  </span>
                )}
                {step.costMicros !== null && (
                  <Badge tone="accent">{usd(step.costMicros)}</Badge>
                )}
                {step.unmatchedStart && (
                  <Badge tone="warning">thiếu kết thúc</Badge>
                )}
              </div>
              <div className="mt-1 flex flex-wrap gap-2 pl-8 text-xs text-muted-foreground">
                <span className="font-mono">{instantUtc(step.timestamp)}</span>
                {step.argumentStructure !== null && (
                  <Badge tone={structureTone(step.argumentStructure)}>
                    args: {step.argumentStructure}
                  </Badge>
                )}
                {step.outputStructure !== null && (
                  <Badge tone={structureTone(step.outputStructure)}>
                    output: {step.outputStructure}
                  </Badge>
                )}
                {step.ruleCodes !== null && (
                  <span className="font-mono">mã: {step.ruleCodes || "—"}</span>
                )}
                {step.violationCount !== null && (
                  <span>{step.violationCount} vi phạm</span>
                )}
              </div>
            </li>
          ))}
        </ol>
      </Card>

      <Card>
        <CardHeader
          title="Giới hạn của trace này"
          description="Những gì dòng sự kiện hiện tại không thể tái dựng."
        />
        <ul className="list-disc pl-5 text-sm text-muted-foreground">
          {view.trace.limitations.map((limitation) => (
            <li key={limitation}>{limitation}</li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
