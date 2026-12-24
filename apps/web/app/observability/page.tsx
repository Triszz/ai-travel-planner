import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import {
  ApiError,
  getObservabilityAlerts,
  getObservabilityMetrics,
  type AlertHistoryResponse,
  type ObservabilityMetricsResponse,
} from "../../lib/api";
import {
  average,
  count,
  duration,
  instantUtc,
  percent,
  rate,
  sloTone,
  unavailable,
  usd,
} from "../../lib/observability-format";
import { getAccessToken } from "../../lib/session";
import { Badge } from "../../components/ui/badge";
import { Card, CardHeader } from "../../components/ui/card";
import {
  EmptyState,
  UnauthorizedState,
} from "../../components/ui/state-message";

export const metadata: Metadata = {
  title: "Váº­n hÃ nh",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

/** One metric tile. `value` is already formatted, never a bare null. */
function Metric({
  label,
  value,
  detail,
  muted = false,
}: {
  label: string;
  value: string;
  detail?: string;
  muted?: boolean;
}) {
  return (
    <div className="rounded-md border border-border bg-surface-muted/40 px-3 py-2.5">
      <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </dt>
      <dd
        className={
          muted
            ? "mt-1 text-sm font-medium text-warning"
            : "mt-1 font-display text-xl font-semibold tabular-nums text-foreground"
        }
      >
        {value}
      </dd>
      {detail !== undefined && (
        <p className="mt-0.5 text-xs text-muted-foreground">{detail}</p>
      )}
    </div>
  );
}

/**
 * The operator dashboard.
 *
 * Every number comes from `GET /observability/metrics`, which returns the
 * Phase 2.2 aggregation unchanged: no formula is recomputed here. A metric the
 * backend could not compute is shown with its reason, never as `0`.
 */
export default async function ObservabilityPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string; runId?: string }>;
}) {
  const token = await getAccessToken();

  if (token === null) {
    redirect("/login?next=%2Fobservability");
  }

  const { from, to, runId } = await searchParams;

  let view: ObservabilityMetricsResponse | null = null;
  let alerts: AlertHistoryResponse | null = null;
  let failure: ApiError | null = null;

  try {
    [view, alerts] = await Promise.all([
      getObservabilityMetrics(token, {
        ...(from === undefined ? {} : { from }),
        ...(to === undefined ? {} : { to }),
      }),
      getObservabilityAlerts(token),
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
            ? "TÃ i khoáº£n nÃ y khÃ´ng Ä‘Æ°á»£c xem dá»¯ liá»‡u váº­n hÃ nh"
            : "KhÃ´ng Ä‘á»c Ä‘Æ°á»£c dá»¯ liá»‡u váº­n hÃ nh"
        }
        description={
          failure.status === 403
            ? "Viá»‡c xem telemetry lÃ  quyá»n chá»‰ Ä‘á»c, chá»‰ dÃ nh cho tÃ i khoáº£n váº­n hÃ nh Ä‘Ã£ Ä‘Æ°á»£c cáº¥u hÃ¬nh. TÃ i khoáº£n cá»§a báº¡n váº«n dÃ¹ng Ä‘Æ°á»£c á»©ng dá»¥ng bÃ¬nh thÆ°á»ng."
            : "MÃ¡y chá»§ khÃ´ng tráº£ vá» dá»¯ liá»‡u váº­n hÃ nh. Thá»­ táº£i láº¡i trang."
        }
        action={
          <Link href="/" className="text-sm font-medium text-primary underline">
            Vá» trang chá»§
          </Link>
        }
      />
    );
  }

  if (view === null) {
    return null;
  }

  const { metrics, slo, source, spend } = view;
  const toolCalls = metrics.toolStructure;
  const limitCalls = metrics.limits.byLimit.TOOL_CALLS ?? 0;
  const limitTimeout =
    (metrics.limits.byLimit.TIMEOUT ?? 0) + metrics.runStatuses.timedOut;
  const maxPlans = Math.max(
    1,
    ...metrics.plansPerHour.map((bucket) => bucket.plans),
  );

  return (
    <div className="flex flex-col gap-6">
      <header className="border-b border-border/70 pb-5">
        <p className="eyebrow">Váº­n hÃ nh Â· chá»‰ Ä‘á»c</p>
        <h1 className="display-title mt-2 text-3xl">Báº£ng Ä‘iá»u khiá»ƒn</h1>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
          Sá»‘ liá»‡u tá»•ng há»£p tá»« telemetry cá»§a backend. Má»i con sá»‘
          Ä‘áº¿n tá»« táº§ng tá»•ng há»£p cá»§a mÃ¡y chá»§; trang nÃ y khÃ´ng
          tá»± tÃ­nh láº¡i. Thá»i gian: {view.timezone}.
        </p>
        <p className="mt-2 text-xs text-muted-foreground">
          Khoáº£ng: {instantUtc(view.rangeStart)} â†’{" "}
          {instantUtc(view.rangeEnd)} Â· Dá»¯ liá»‡u cáº­p nháº­t láº§n cuá»‘i:{" "}
          {instantUtc(view.dataUpdatedAt)}
        </p>
        <nav className="mt-3 flex flex-wrap gap-3 text-sm">
          <Link href="/observability" className="underline">
            Báº£ng Ä‘iá»u khiá»ƒn
          </Link>
          <Link href="/observability/alerts" className="underline">
            Lá»‹ch sá»­ cáº£nh bÃ¡o
          </Link>
          <Link
            href={`/observability${runId === undefined ? "" : `?runId=${encodeURIComponent(runId)}`}#run-lookup`}
            className="underline"
          >
            Tra cá»©u run
          </Link>
        </nav>
      </header>

      {!source.available && (
        <div className="rounded-md border border-warning/40 bg-warning/8 px-4 py-3 text-sm text-warning">
          Nguá»“n telemetry khÃ´ng Ä‘á»c Ä‘Æ°á»£c
          {source.error === null ? "" : ` (${source.error.code})`}: má»i sá»‘
          liá»‡u bÃªn dÆ°á»›i lÃ  rá»—ng, khÃ´ng pháº£i báº±ng khÃ´ng.
        </div>
      )}

      {source.parseErrors.length > 0 && (
        <div className="rounded-md border border-warning/40 bg-warning/8 px-4 py-3 text-sm text-warning">
          {source.parseErrors.length} dÃ²ng telemetry khÃ´ng Ä‘á»c Ä‘Æ°á»£c vÃ 
          Ä‘Ã£ bá»‹ bá» qua (khÃ´ng áº£nh hÆ°á»Ÿng cÃ¡c dÃ²ng khÃ¡c). DÃ²ng
          Ä‘áº§u tiÃªn: {source.parseErrors[0]?.line} (
          {source.parseErrors[0]?.reason}).
        </div>
      )}

      <Card>
        <CardHeader
          title="SLO"
          description={
            slo.reason ?? `${slo.targetPercent}% trong 24 giá» gáº§n nháº¥t`
          }
          action={<Badge tone={sloTone(slo.state)}>{slo.state}</Badge>}
        />
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Metric
            label="Äáº¡t Ä‘Æ°á»£c"
            value={percent(slo.achievedPercent)}
            detail={`má»¥c tiÃªu ${slo.targetPercent}%`}
          />
          <Metric
            label="Run Ä‘á»§ Ä‘iá»u kiá»‡n"
            value={count(slo.eligible)}
            detail={`tá»‘i thiá»ƒu ${slo.minimumSamples} Ä‘á»ƒ Ä‘Ã¡nh giÃ¡`}
          />
          <Metric
            label="Äáº¡t / cháº­m / lá»—i"
            value={`${slo.good} / ${slo.slow} / ${slo.failed}`}
            detail={`ngÆ°á»¡ng ${duration(slo.thresholdMs)}`}
          />
          <Metric
            label="Bá»‹ loáº¡i"
            value={`${slo.exclusions.inFlight} / ${slo.exclusions.ambiguous} / ${slo.exclusions.invalidDuration}`}
            detail="Ä‘ang cháº¡y / mÃ¢u thuáº«n / thiáº¿u thá»i lÆ°á»£ng"
          />
        </dl>
      </Card>

      <Card>
        <CardHeader
          title="Káº¿ hoáº¡ch má»—i giá»"
          description="Má»—i run tÃ­nh má»™t láº§n, theo giá» UTC cá»§a thá»i Ä‘iá»ƒm báº¯t Ä‘áº§u."
        />
        {metrics.plansPerHour.length === 0 ? (
          <EmptyState
            headingLevel={3}
            title="ChÆ°a cÃ³ run nÃ o trong khoáº£ng nÃ y"
            description="KhÃ´ng cÃ³ run báº¯t Ä‘áº§u trong khoáº£ng Ä‘Ã£ chá»n, nÃªn khÃ´ng cÃ³ cá»™t nÃ o. ÄÃ¢y lÃ  rá»—ng, khÃ´ng pháº£i báº±ng khÃ´ng."
          />
        ) : (
          <ul className="flex flex-col gap-1.5">
            {metrics.plansPerHour.map((bucket) => (
              <li
                key={bucket.hourUtc}
                className="flex items-center gap-3 text-sm"
              >
                <span className="w-28 shrink-0 font-mono text-xs text-muted-foreground">
                  {bucket.hourUtc}
                </span>
                <span
                  aria-hidden="true"
                  className="h-3 rounded-sm bg-primary/70"
                  style={{
                    width: `${Math.max(4, (bucket.plans / maxPlans) * 100)}%`,
                  }}
                />
                <span className="tabular-nums">{bucket.plans}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="Thá»i lÆ°á»£ng láº­p káº¿ hoáº¡ch"
            description="Nearest-rank trÃªn run cÃ³ Ä‘Ãºng má»™t sá»± kiá»‡n káº¿t thÃºc há»£p lá»‡."
          />
          <dl className="grid gap-3 sm:grid-cols-2">
            <Metric
              label="p50"
              value={duration(metrics.planDurationMs.p50)}
              detail={`${metrics.planDurationMs.samples} máº«u`}
            />
            <Metric
              label="p90"
              value={duration(metrics.planDurationMs.p90)}
              detail={`${metrics.planDurationMs.samples} máº«u`}
            />
            <Metric
              label="p50 (thÃ nh cÃ´ng)"
              value={duration(metrics.successfulPlanDurationMs.p50)}
              detail={`${metrics.successfulPlanDurationMs.samples} máº«u`}
            />
            <Metric
              label="p90 (thÃ nh cÃ´ng)"
              value={duration(metrics.successfulPlanDurationMs.p90)}
              detail={`${metrics.successfulPlanDurationMs.samples} máº«u`}
            />
          </dl>
        </Card>

        <Card>
          <CardHeader
            title="Cáº¥u trÃºc lá»i gá»i cÃ´ng cá»¥"
            description="Tá»­ sá»‘: cáº£ tham sá»‘ vÃ  káº¿t quáº£ há»£p lá»‡. Máº«u sá»‘: má»i lá»i gá»i Ä‘Ã£ hoÃ n táº¥t."
          />
          <dl className="grid gap-3 sm:grid-cols-2">
            <Metric
              label="Tá»‰ lá»‡ Ä‘Ãºng"
              value={rate(toolCalls.rate)}
              detail={`${toolCalls.valid} / ${toolCalls.total}`}
            />
            <Metric
              label="KhÃ´ng rÃµ"
              value={count(toolCalls.unknown)}
              detail={`${toolCalls.startedWithoutCompletion} láº§n báº¯t Ä‘áº§u thiáº¿u káº¿t thÃºc`}
              muted={toolCalls.startedWithoutCompletion > 0}
            />
            <Metric
              label="Tham sá»‘"
              value={`${toolCalls.argumentValid} / ${toolCalls.argumentInvalid}`}
              detail="há»£p lá»‡ / khÃ´ng há»£p lá»‡"
            />
            <Metric
              label="Káº¿t quáº£"
              value={`${toolCalls.outputValid} / ${toolCalls.outputInvalid}`}
              detail="há»£p lá»‡ / khÃ´ng há»£p lá»‡"
            />
          </dl>
        </Card>

        <Card>
          <CardHeader
            title="VÃ²ng sá»­a lá»—i"
            description="Má»—i vÃ²ng tÃ­nh má»™t láº§n cho má»—i run."
          />
          <dl className="grid gap-3 sm:grid-cols-3">
            <Metric label="Tá»•ng" value={count(metrics.repairs.total)} />
            <Metric
              label="Run cÃ³ sá»­a"
              value={count(metrics.repairs.runsWithRepair)}
            />
            <Metric
              label="TB má»—i run"
              value={average(metrics.repairs.averagePerEligibleRun)}
              detail={`${metrics.repairs.eligibleRuns} run Ä‘á»§ Ä‘iá»u kiá»‡n`}
            />
          </dl>
        </Card>

        <Card>
          <CardHeader
            title="Giá»›i háº¡n vÃ  lá»—i"
            description="Run bá»‹ cáº¯t bá»Ÿi giá»›i háº¡n, vÃ  lá»i gá»i model lá»—i."
          />
          <dl className="grid gap-3 sm:grid-cols-2">
            <Metric
              label="Dá»«ng: 12 láº§n gá»i"
              value={count(limitCalls)}
              detail="giá»›i háº¡n sá»‘ láº§n gá»i cÃ´ng cá»¥"
            />
            <Metric
              label="Dá»«ng: 90 giÃ¢y"
              value={count(limitTimeout)}
              detail="háº¿t thá»i gian"
            />
            <Metric
              label="Model lá»—i / timeout"
              value={`${metrics.modelCalls.failed} / ${metrics.modelCalls.timedOut}`}
              detail={`${metrics.modelCalls.succeeded} thÃ nh cÃ´ng trÃªn ${metrics.modelCalls.total}`}
            />
            <Metric
              label="Chi phí model"
              value={
                metrics.modelSpend.available
                  ? usd(metrics.modelSpend.costMicros)
                  : unavailable(metrics.modelSpend.reason)
              }
              detail={`${metrics.modelSpend.pricedCalls} lá»i gá»i Ä‘Ã£ tÃ­nh giÃ¡ / ${metrics.modelSpend.unpricedCalls} chÆ°a tÃ­nh Ä‘Æ°á»£c`}
              muted={!metrics.modelSpend.available}
            />
          </dl>
        </Card>

        <Card>
          <CardHeader
            title="NgÃ¢n sÃ¡ch model"
            description="Má»©c chi Ä‘Ã£ dÃ¹ng so vá»›i háº¡n má»©c cáº¥u hÃ¬nh. Khi háº¡n má»©c háº¿t, lá»i gá»i model bá»‹ tá»« chá»‘i."
            action={
              <Badge tone={spend.capped ? "warning" : "neutral"}>
                {spend.capped
                  ? `${spend.utilizationPercent}%`
                  : "khÃ´ng giá»›i háº¡n"}
              </Badge>
            }
          />
          <dl className="grid gap-3 sm:grid-cols-2">
            <Metric
              label="ÄÃ£ dÃ¹ng"
              value={usd(spend.spentMicros)}
              detail={
                spend.reservedMicros > 0
                  ? `gá»“m ${usd(spend.reservedMicros)} Ä‘ang giá»¯ cho lá»i gá»i chÆ°a xong`
                  : "khÃ´ng cÃ³ lá»i gá»i nÃ o Ä‘ang cháº¡y"
              }
            />
            <Metric
              label="Háº¡n má»©c"
              value={spend.capped ? usd(spend.capMicros) : "khÃ´ng Ä‘áº·t"}
              detail={`nguá»“n: ${spend.source}`}
            />
            <Metric
              label="CÃ²n láº¡i"
              value={
                spend.capped ? usd(spend.remainingMicros) : "không giới hạn"
              }
              detail={`báº£ng giÃ¡ ${spend.tableVersion}`}
            />
            <Metric
              label="Lá»i gá»i khÃ´ng rÃµ giÃ¡"
              value={count(spend.unknownCostCalls)}
              detail={
                spend.policy === "refuse"
                  ? "chÃ­nh sÃ¡ch: tá»« chá»‘i khi khÃ´ng rÃµ giÃ¡"
                  : "chÃ­nh sÃ¡ch: váº«n gá»i, ghi nháº­n chÆ°a rÃµ giÃ¡"
              }
              muted={spend.unknownCostCalls > 0}
            />
          </dl>
        </Card>
      </div>

      <Card>
        <CardHeader
          title="Vi pháº¡m bá»‹ cháº·n"
          description="Run bá»‹ tá»« chá»‘i, sá»‘ mÃ£ lá»—i riÃªng biá»‡t, vÃ  sá»‘ vi pháº¡m."
        />
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Metric
            label="Run bá»‹ tá»« chá»‘i"
            value={count(metrics.validator.rejectedRuns)}
          />
          <Metric
            label="Láº§n kiá»ƒm tra tá»« chá»‘i"
            value={count(metrics.validator.rejectedExecutions)}
          />
          <Metric
            label="Sá»‘ vi pháº¡m"
            value={count(metrics.validator.violationInstances)}
          />
          <Metric
            label="Validator Ä‘áº¡t"
            value={count(metrics.validator.passedExecutions)}
          />
        </dl>
        {Object.keys(metrics.validator.byCode).length > 0 && (
          <ul className="mt-3 flex flex-wrap gap-2">
            {Object.entries(metrics.validator.byCode).map(([code, value]) => (
              <li key={code}>
                <Badge tone="neutral">
                  {code} Â· {value}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <CardHeader
          title="Cháº¥t lÆ°á»£ng dá»¯ liá»‡u"
          description="Sá»± kiá»‡n thiáº¿u, trÃ¹ng hoáº·c mÃ¢u thuáº«n: Ä‘Æ°á»£c bÃ¡o, khÃ´ng Ä‘Æ°á»£c sá»­a ngáº§m."
          action={
            <Badge tone={metrics.dataQuality.complete ? "success" : "warning"}>
              {metrics.dataQuality.complete
                ? "Ä‘áº§y Ä‘á»§"
                : "cÃ³ cáº£nh bÃ¡o"}
            </Badge>
          }
        />
        {metrics.dataQuality.issues.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            KhÃ´ng cÃ³ váº¥n Ä‘á» nÃ o trong khoáº£ng nÃ y.
          </p>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {metrics.dataQuality.issues.map((issue) => (
              <li key={issue.code}>
                <Badge tone="warning">
                  {issue.code} Â· {issue.count}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card id="run-lookup">
        <CardHeader
          title="Tra cá»©u run"
          description="Nháº­p run id Ä‘á»ƒ xem má»i sá»± kiá»‡n cá»§a run Ä‘Ã³ vÃ  báº£n trace."
        />
        <form
          action="/observability/run"
          method="get"
          className="flex flex-wrap gap-2"
        >
          <label htmlFor="runId" className="sr-only">
            Run id
          </label>
          <input
            id="runId"
            name="runId"
            defaultValue={runId ?? ""}
            placeholder="11111111-2222-3333-4444-555555555555"
            className="min-w-72 flex-1 rounded-md border border-border bg-surface px-3 py-2 font-mono text-sm"
          />
          <button
            type="submit"
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
          >
            TÃ¬m
          </button>
        </form>
      </Card>

      <Card>
        <CardHeader
          title="Cáº£nh bÃ¡o gáº§n nháº¥t"
          description="Má»™t cáº£nh bÃ¡o cho má»—i Ä‘á»£t vi pháº¡m liÃªn tá»¥c, khÃ´ng láº·p láº¡i."
          action={
            <Link href="/observability/alerts" className="text-sm underline">
              Xem táº¥t cáº£
            </Link>
          }
        />
        {alerts === null || alerts.entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            ChÆ°a cÃ³ cáº£nh bÃ¡o nÃ o Ä‘Æ°á»£c ghi.
          </p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {alerts.entries
              .slice(-5)
              .reverse()
              .map((entry, index) => (
                <li
                  key={`${entry.alertId}-${entry.transition}-${index}`}
                  className="flex flex-wrap items-center gap-2"
                >
                  <Badge
                    tone={entry.status === "firing" ? "danger" : "success"}
                  >
                    {entry.status}
                  </Badge>
                  <span className="font-mono text-xs">
                    {instantUtc(entry.timestamp)}
                  </span>
                  <span className="tabular-nums">
                    {percent(entry.measuredPercent)} / {entry.thresholdPercent}%
                  </span>
                  <Badge tone="neutral">{entry.source}</Badge>
                </li>
              ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
