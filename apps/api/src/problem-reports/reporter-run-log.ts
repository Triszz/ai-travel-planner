/**
 * One run as the member who reported it may read it.
 *
 * This is a deliberately narrow read model, not the operator view. The
 * operator endpoint returns the raw event stream; here every field is taken
 * from the already-derived trace, so what a reporter sees is exactly what
 * `buildRunTrace` can honestly say about their own run:
 *
 * - no raw event objects and no attributes bag;
 * - no prompt, model output or tool result (the trace never carries them);
 * - no other member's id, name or email;
 * - no telemetry storage path or internal error message.
 *
 * A field the trace cannot support is null, never invented.
 */

import { buildRunTrace } from '../observability/run-trace.js';
import type { MetricEvent } from '../observability/metrics.js';

/** The most steps one reporter view returns. */
export const MAX_REPORTER_RUN_LOG_STEPS = 500;

/** One step, as a reporter may see it. */
export interface ReporterRunLogStep {
  readonly index: number;
  /** `run`, `model`, `tool`, `repair`, `validator` or `other`. */
  readonly kind: string;
  readonly timestamp: string | null;
  readonly eventName: string;
  readonly status: string | null;
  /** Recorded duration, or null when the event carried none. */
  readonly durationMs: number | null;
  /** The tool or model name, when the event names one. */
  readonly name: string | null;
  /** The validator's rule codes, for a validator event. */
  readonly ruleCodes: string | null;
  readonly violationCount: number | null;
  /** The limit that ended the run, for a limit stop. */
  readonly limit: string | null;
  /** A started span with no later completion of its family. */
  readonly unmatchedStart: boolean;
}

export interface ReporterRunLogView {
  readonly reportId: string;
  readonly runId: string;
  readonly timezone: 'UTC';
  /** False when the telemetry stream could not be read at all. */
  readonly sourceAvailable: boolean;
  readonly dataUpdatedAt: string | null;
  readonly startedAt: string | null;
  readonly terminatedAt: string | null;
  readonly terminalOutcome: string | null;
  readonly durationMs: number | null;
  readonly steps: readonly ReporterRunLogStep[];
  readonly total: number;
  readonly truncated: boolean;
  /** What this view cannot show, in plain words. */
  readonly limitations: readonly string[];
}

/**
 * Builds the reporter-safe view of one run.
 *
 * The caller has already established that the report and the run belong to
 * the member; this function only decides what may be shown, so the narrowing
 * is in one place and cannot be forgotten by a second caller.
 */
export function buildReporterRunLog(input: {
  readonly reportId: string;
  readonly runId: string;
  readonly events: readonly MetricEvent[];
  readonly available: boolean;
  readonly dataUpdatedAt: string | null;
}): ReporterRunLogView {
  // Only this run's events, matched on the exact id: never a prefix match.
  const matched = input.events.filter((event) => event.runId === input.runId);
  const kept = matched.slice(0, MAX_REPORTER_RUN_LOG_STEPS);
  const trace = buildRunTrace(input.runId, kept);

  return {
    reportId: input.reportId,
    runId: input.runId,
    timezone: 'UTC',
    sourceAvailable: input.available,
    dataUpdatedAt: input.dataUpdatedAt,
    startedAt: trace.startedAt,
    terminatedAt: trace.terminatedAt,
    terminalOutcome: trace.terminalOutcome,
    durationMs: trace.durationMs,
    steps: trace.steps.map((step) => ({
      index: step.index,
      kind: step.kind,
      timestamp: step.timestamp,
      eventName: step.eventName,
      status: step.status,
      durationMs: step.durationMs,
      name: step.name,
      ruleCodes: step.ruleCodes,
      violationCount: step.violationCount,
      limit: step.limit,
      unmatchedStart: step.unmatchedStart,
    })),
    total: matched.length,
    truncated: matched.length > kept.length,
    limitations: [
      ...trace.limitations,
      'Đây là bản rút gọn an toàn: không có prompt, kết quả của model hay dữ liệu công cụ.',
    ],
  };
}
