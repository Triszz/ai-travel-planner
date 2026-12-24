import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import {
  ApiError,
  getObservabilityAlerts,
  getObservabilityMetrics,
  type AlertHistoryResponse,
  type ObservabilityMetricsResponse,
} from "../../../lib/api";
import {
  alertTone,
  instantUtc,
  percent,
  sloTone,
} from "../../../lib/observability-format";
import { getAccessToken } from "../../../lib/session";
import { Badge } from "../../../components/ui/badge";
import { Card, CardHeader } from "../../../components/ui/card";
import {
  EmptyState,
  UnauthorizedState,
} from "../../../components/ui/state-message";

export const metadata: Metadata = {
  title: "Cảnh báo",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

/**
 * The alert history.
 *
 * It shows the current SLO state next to the recorded entries, so an operator
 * can see whether an open alert still corresponds to the live value. A
 * `rehearsal` entry is labelled: it was produced on purpose to demonstrate the
 * mechanism, and it is not production evidence.
 */
export default async function AlertsPage() {
  const token = await getAccessToken();

  if (token === null) {
    redirect("/login?next=%2Fobservability%2Falerts");
  }

  let history: AlertHistoryResponse | null = null;
  let metrics: ObservabilityMetricsResponse | null = null;
  let failure: ApiError | null = null;

  try {
    [history, metrics] = await Promise.all([
      getObservabilityAlerts(token),
      getObservabilityMetrics(token),
    ]);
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
          failure.status === 403
            ? "Tài khoản này không được xem dữ liệu vận hành"
            : "Không đọc được lịch sử cảnh báo"
        }
        description="Việc xem telemetry và cảnh báo chỉ dành cho tài khoản vận hành đã được cấu hình."
        action={
          <Link href="/" className="text-sm font-medium text-primary underline">
            Về trang chủ
          </Link>
        }
      />
    );
  }

  if (history === null || metrics === null) {
    return null;
  }

  return (
    <div className="flex flex-col gap-6">
      <header className="border-b border-border/70 pb-5">
        <p className="eyebrow">Vận hành · chỉ đọc</p>
        <h1 className="display-title mt-2 text-3xl">Lịch sử cảnh báo</h1>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
          Một quy tắc: SLO{" "}
          <span className="font-mono">{history.rule.sloId}</span> bị vi phạm.
          Mỗi đợt vi phạm liên tục mở đúng một cảnh báo; khi SLO trở lại bình
          thường, cảnh báo được đóng lại. Thiếu dữ liệu không phải là bình
          thường.
        </p>
        <p className="mt-2 text-sm">
          <Link href="/observability" className="underline">
            ← Bảng điều khiển
          </Link>
        </p>
      </header>

      <Card>
        <CardHeader
          title="Hiện tại"
          description={`Đánh giá gần nhất ${instantUtc(history.current.lastEvaluatedAt)} · cửa sổ 24 giờ trượt`}
          action={
            <Badge tone={sloTone(metrics.slo.state)}>{metrics.slo.state}</Badge>
          }
        />
        <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">
              Đạt được
            </dt>
            <dd className="mt-1 font-display text-xl font-semibold tabular-nums">
              {percent(metrics.slo.achievedPercent)}
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">
              Mục tiêu
            </dt>
            <dd className="mt-1 font-display text-xl font-semibold tabular-nums">
              {metrics.slo.targetPercent}%
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">
              Run đủ điều kiện
            </dt>
            <dd className="mt-1 font-display text-xl font-semibold tabular-nums">
              {metrics.slo.eligible}
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">
              Cảnh báo đang mở
            </dt>
            <dd className="mt-1">
              {history.current.open === null ? (
                <Badge tone="success">không có</Badge>
              ) : (
                <Badge tone="danger">đang mở</Badge>
              )}
            </dd>
          </div>
        </dl>
      </Card>

      <Card>
        <CardHeader
          title="Các mục đã ghi"
          description={`${history.total} mục · quy tắc ${history.rule.id} · mức ${history.rule.severity}`}
        />
        {history.entries.length === 0 ? (
          <EmptyState
            headingLevel={3}
            title="Chưa có cảnh báo nào"
            description="Lịch sử trống cho đến khi SLO bị vi phạm (đủ mẫu) và bộ đánh giá chạy. Trống không có nghĩa là hệ thống khoẻ."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3">Thời điểm (UTC)</th>
                  <th className="py-2 pr-3">Trạng thái</th>
                  <th className="py-2 pr-3">Chuyển tiếp</th>
                  <th className="py-2 pr-3">Đo được</th>
                  <th className="py-2 pr-3">Run</th>
                  <th className="py-2 pr-3">Nguồn</th>
                  <th className="py-2">Cửa sổ</th>
                </tr>
              </thead>
              <tbody>
                {[...history.entries].reverse().map((entry, index) => (
                  <tr
                    key={`${entry.alertId}-${entry.transition}-${index}`}
                    className="border-t border-border/60"
                  >
                    <td className="py-2 pr-3 font-mono text-xs">
                      {instantUtc(entry.timestamp)}
                    </td>
                    <td className="py-2 pr-3">
                      <Badge tone={alertTone(entry.status)}>
                        {entry.status}
                      </Badge>
                    </td>
                    <td className="py-2 pr-3 text-xs">{entry.transition}</td>
                    <td className="py-2 pr-3 tabular-nums">
                      {percent(entry.measuredPercent)} /{" "}
                      {entry.thresholdPercent}%
                    </td>
                    <td className="py-2 pr-3 tabular-nums">
                      {entry.good}/{entry.eligible}
                    </td>
                    <td className="py-2 pr-3">
                      <Badge
                        tone={
                          entry.source === "production" ? "neutral" : "warning"
                        }
                      >
                        {entry.source}
                      </Badge>
                    </td>
                    <td className="py-2 font-mono text-xs">
                      {instantUtc(entry.windowStart)} →{" "}
                      {instantUtc(entry.windowEnd)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
