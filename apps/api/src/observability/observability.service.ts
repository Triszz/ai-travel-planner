/**
 * The read model of the observability dashboard.
 *
 * Everything here is read-only and built from the Phase 2.2 aggregation: the
 * dashboard never re-implements a formula, it renders what `aggregateMetrics`
 * returned.
 *
 * Query parameters are validated and bounded here, at the boundary, so a
 * crafted request cannot make the process read the whole log or return it.
 */

import { Inject, Injectable } from '@nestjs/common';

import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import {
  aggregateMetrics,
  type MetricEvent,
  type MetricsSnapshot,
} from './metrics.js';
import type { ParseError } from './metrics-reader.js';
import { evaluateSlo, type SloEvaluation } from './slo.js';
import {
  replayHistory,
  type AlertHistoryStore,
  type AlertRecord,
  type AlertState,
} from './alerting.js';
import {
  evaluateOnce,
  type EvaluationLease,
  type EvaluationLog,
  type EvaluationRecord,
} from './evaluator.js';
import type { SchedulerStatus, StorageBackend } from './config.js';
import { buildRunTrace, type RunTrace } from './run-trace.js';
import type { TelemetryRead, TelemetryStore } from './telemetry-store.js';
import {
  processSpendLedger,
  type SpendLedger,
  type SpendSnapshot,
} from './spend-cap.js';

export const TELEMETRY_STORE = Symbol('TELEMETRY_STORE');
export const ALERT_HISTORY_STORE = Symbol('ALERT_HISTORY_STORE');
export const OBSERVABILITY_CLOCK = Symbol('OBSERVABILITY_CLOCK');
export const EVALUATION_LEASE = Symbol('EVALUATION_LEASE');
export const EVALUATION_LOG = Symbol('EVALUATION_LOG');

/** Which storage the deployment actually uses. Never a path. */
export type { StorageBackend, SchedulerStatus } from './config.js';

export interface HealthView {
  readonly generatedAt: string;
  readonly timezone: 'UTC';
  readonly storage: {
    readonly backend: StorageBackend;
    readonly telemetry: {
      readonly available: boolean;
      readonly dataUpdatedAt: string | null;
      readonly linesKept: number;
    };
    readonly alertHistory: {
      readonly available: boolean;
      readonly entries: number;
    };
  };
  readonly scheduler: {
    readonly configured: boolean;
    readonly intervalMinutes: number;
    readonly nextRunAt: string | null;
    readonly nextRunKnown: boolean;
  };
  readonly lastEvaluation: {
    readonly evaluatedAt: string;
    readonly source: 'production' | 'rehearsal';
    readonly outcome: string;
    readonly sloState: string;
    readonly measuredPercent: number | null;
    readonly eligible: number;
    readonly good: number;
    readonly durationMs: number;
    readonly healthy: boolean;
  } | null;
  readonly healthy: boolean;
  readonly problems: readonly string[];
}

/** The bounds of every query. */
export const OBSERVABILITY_LIMITS = {
  /** The longest window a metrics request may ask for. */
  maxRangeMs: 7 * 24 * 60 * 60 * 1000,
  /** The default window, matching the SLO's. */
  defaultRangeMs: 24 * 60 * 60 * 1000,
  /** The most events one run lookup returns. */
  maxRunEvents: 500,
  /** The most alert entries one history request returns. */
  maxAlertEntries: 200,
  /** The run id shape: a uuid or an opaque id, never free text. */
  runIdPattern: /^[A-Za-z0-9_.:-]{1,64}$/,
} as const;

export interface MetricsView {
  readonly generatedAt: string;
  readonly timezone: 'UTC';
  readonly rangeStart: string;
  readonly rangeEnd: string;
  readonly dataUpdatedAt: string | null;
  readonly metrics: MetricsSnapshot;
  readonly slo: SloEvaluation;
  readonly alert: AlertState;
  /**
   * The spend cap and what the process has used of it.
   *
   * The window's own spend is in `metrics.modelSpend`; this is the budget the
   * running process enforces, which is not windowed: a cap that forgot last
   * hour's spend would not be a cap.
   */
  readonly spend: SpendSnapshot;
  readonly source: {
    readonly available: boolean;
    readonly error: TelemetryRead['error'];
    readonly linesKept: number;
    readonly parseErrors: readonly ParseError[];
  };
}

export interface RunLookupView {
  readonly runId: string;
  readonly timezone: 'UTC';
  readonly dataUpdatedAt: string | null;
  readonly events: readonly MetricEvent[];
  readonly total: number;
  readonly truncated: boolean;
  readonly trace: RunTrace;
  readonly source: {
    readonly available: boolean;
    readonly error: TelemetryRead['error'];
  };
}

export interface AlertHistoryView {
  readonly rule: {
    readonly id: string;
    readonly severity: string;
    readonly sloId: string;
    readonly firingState: string;
  };
  readonly current: AlertState;
  readonly entries: readonly AlertRecord[];
  readonly total: number;
  readonly truncated: boolean;
}

/** Parses one ISO instant, or rejects it. */
function parseInstant(value: string | undefined, name: string): number | null {
  if (value === undefined || value === '') {
    return null;
  }

  const parsed = Date.parse(value);

  if (Number.isNaN(parsed)) {
    throw new ProblemDetailsException({
      status: 400,
      type: 'https://atp.example/problems/invalid-query',
      code: 'INVALID_QUERY',
      title: 'Invalid query',
      detail: `${name} must be an ISO 8601 instant.`,
    });
  }

  return parsed;
}

/** Events inside the window, by their own timestamp. */
function withinWindow(
  events: readonly MetricEvent[],
  from: number,
  to: number,
): MetricEvent[] {
  return events.filter((event) => {
    const at = Date.parse(event.timestamp);

    return !Number.isNaN(at) && at >= from && at <= to;
  });
}

@Injectable()
export class ObservabilityService {
  constructor(
    @Inject(TELEMETRY_STORE) private readonly store: TelemetryStore,
    @Inject(ALERT_HISTORY_STORE) private readonly history: AlertHistoryStore,
    @Inject(OBSERVABILITY_CLOCK) private readonly now: () => number,
    @Inject(EVALUATION_LEASE) private readonly lease: EvaluationLease,
    @Inject(EVALUATION_LOG) private readonly log: EvaluationLog,
    private readonly storageBackend: StorageBackend = 'file',
    private readonly scheduler: SchedulerStatus = {
      configured: false,
      intervalMinutes: 15,
    },
    private readonly production: boolean = false,
    /**
     * The spend ledger to report. It defaults to the process's one ledger, so
     * the dashboard shows the same budget the agent loop reserves against.
     */
    private readonly spend: SpendLedger = processSpendLedger(),
  ) {}

  /** Validates a run id: the same shape the events carry. */
  assertRunId(runId: string): string {
    if (runId === '' || !OBSERVABILITY_LIMITS.runIdPattern.test(runId)) {
      throw new ProblemDetailsException({
        status: 400,
        type: 'https://atp.example/problems/invalid-query',
        code: 'INVALID_QUERY',
        title: 'Invalid query',
        detail: 'The run id must be 1-64 characters of [A-Za-z0-9_.:-].',
      });
    }

    return runId;
  }

  async metrics(query: {
    readonly from?: string;
    readonly to?: string;
  }): Promise<MetricsView> {
    const now = this.now();
    const rangeEnd = parseInstant(query.to, 'to') ?? now;
    const rangeStart =
      parseInstant(query.from, 'from') ??
      rangeEnd - OBSERVABILITY_LIMITS.defaultRangeMs;

    if (rangeStart > rangeEnd) {
      throw new ProblemDetailsException({
        status: 400,
        type: 'https://atp.example/problems/invalid-query',
        code: 'INVALID_QUERY',
        title: 'Invalid query',
        detail: 'from must not be after to.',
      });
    }

    if (rangeEnd - rangeStart > OBSERVABILITY_LIMITS.maxRangeMs) {
      throw new ProblemDetailsException({
        status: 400,
        type: 'https://atp.example/problems/invalid-query',
        code: 'INVALID_QUERY',
        title: 'Invalid query',
        detail: 'The range must not exceed 7 days.',
      });
    }

    const read = await this.store.read();
    const events = withinWindow(read.events, rangeStart, rangeEnd);
    const metrics = aggregateMetrics(events);
    // The SLO always uses its own rolling 24-hour window, ending at `to`.
    const slo = evaluateSlo(read.events, rangeEnd);
    const alert = replayHistory(await this.history.read());

    return {
      generatedAt: new Date(now).toISOString(),
      timezone: 'UTC',
      rangeStart: new Date(rangeStart).toISOString(),
      rangeEnd: new Date(rangeEnd).toISOString(),
      dataUpdatedAt: read.modifiedAt,
      metrics,
      slo,
      alert,
      spend: this.spend.snapshot(),
      source: {
        available: read.error === null,
        error: read.error,
        linesKept: read.linesKept,
        // Bounded: a broken file may produce many of them.
        parseErrors: read.parseErrors.slice(0, 50),
      },
    };
  }

  async run(runId: string): Promise<RunLookupView> {
    const id = this.assertRunId(runId);
    const read = await this.store.read();
    // Only the requested run's events, matched on the exact id.
    const matched = read.events.filter((event) => event.runId === id);
    const events = matched.slice(0, OBSERVABILITY_LIMITS.maxRunEvents);

    return {
      runId: id,
      timezone: 'UTC',
      dataUpdatedAt: read.modifiedAt,
      events,
      total: matched.length,
      truncated: matched.length > events.length,
      trace: buildRunTrace(id, events),
      source: { available: read.error === null, error: read.error },
    };
  }

  async alertHistory(): Promise<AlertHistoryView> {
    const entries = [...(await this.history.read())]
      .sort(
        (left, right) =>
          Date.parse(left.timestamp) - Date.parse(right.timestamp),
      )
      .slice(-OBSERVABILITY_LIMITS.maxAlertEntries);

    return {
      rule: {
        id: 'ALERT-SLO-PLAN-LATENCY',
        severity: 'warning',
        sloId: 'SLO-PLAN-LATENCY-24H',
        firingState: 'BREACHED',
      },
      current: replayHistory(entries),
      entries,
      total: entries.length,
      truncated: false,
    };
  }

  /** Evaluates the alert now, under the lease, and records the outcome. */
  async evaluateAndPersist(
    source: 'production' | 'rehearsal',
    nowMs: number = this.now(),
  ): Promise<EvaluationRecord> {
    return evaluateOnce({
      telemetry: this.store,
      history: this.history,
      lease: this.lease,
      log: this.log,
      source,
      now: () => nowMs,
      holder: `${source}:${process.pid}`,
    });
  }

  /**
   * The operational status of the evidence pipeline.
   *
   * Each field is a measurement, not an assumption: the stores are probed by
   * reading them, and the scheduler is reported as configured or not from
   * what the deployment actually provides. "The process is running" is never
   * the answer to "is this healthy".
   */
  async health(): Promise<HealthView> {
    const problems: string[] = [];

    const telemetry = await this.store.read();
    const telemetryAvailable = telemetry.error === null;

    if (!telemetryAvailable) {
      problems.push(
        `Telemetry storage is unavailable (${telemetry.error?.code}).`,
      );
    }

    let alertHistoryAvailable = true;
    let alertEntries = 0;

    try {
      alertEntries = (await this.history.read()).length;
    } catch {
      alertHistoryAvailable = false;
      problems.push('Alert-history storage is unavailable.');
    }

    const last = await this.log.latest().catch(() => null);
    const scheduler = this.scheduler;

    // A stale last run is a failure even when the last one succeeded: a
    // scheduler that stopped firing looks healthy from its own last record.
    const lastEvaluatedAtMs =
      last === null ? null : Date.parse(last.evaluatedAt);
    const staleAfterMs = (scheduler.intervalMinutes + 60) * 60 * 1000;
    const stale =
      lastEvaluatedAtMs !== null &&
      this.now() - lastEvaluatedAtMs > staleAfterMs;

    if (last !== null && last.outcome === 'failed') {
      problems.push('The last evaluation failed.');
    }

    if (stale) {
      problems.push(
        `No evaluation for more than ${scheduler.intervalMinutes + 60} minutes.`,
      );
    }

    if (!scheduler.configured) {
      problems.push(
        'No scheduler is configured, so the SLO is never evaluated.',
      );
    }

    // A production process on the file backend is a durability failure even
    // when every read succeeds: the files disappear on the next restart.
    if (this.production && this.storageBackend === 'file') {
      problems.push(
        'Production is using ephemeral file storage: telemetry and alert history will be lost on restart.',
      );
    }

    return {
      generatedAt: new Date(this.now()).toISOString(),
      timezone: 'UTC',
      storage: {
        // Which backend, not where: never a path, a host or a credential.
        backend: this.storageBackend,
        telemetry: {
          available: telemetryAvailable,
          dataUpdatedAt: telemetry.modifiedAt,
          linesKept: telemetry.linesKept,
        },
        alertHistory: {
          available: alertHistoryAvailable,
          entries: alertEntries,
        },
      },
      scheduler: {
        configured: scheduler.configured,
        intervalMinutes: scheduler.intervalMinutes,
        // An external scheduler's next run is not knowable from here.
        nextRunAt: null,
        nextRunKnown: false,
      },
      lastEvaluation:
        last === null
          ? null
          : {
              evaluatedAt: last.evaluatedAt,
              source: last.source,
              outcome: last.outcome,
              sloState: last.sloState,
              measuredPercent: last.measuredPercent,
              eligible: last.eligible,
              good: last.good,
              durationMs: last.durationMs,
              // A stale or failed run is not reported as a success.
              healthy:
                last.outcome !== 'failed' &&
                last.outcome !== 'skipped_locked' &&
                !stale,
            },
      healthy: problems.length === 0,
      problems,
    };
  }
}
