/**
 * One evaluator execution, made safe to repeat.
 *
 * The evaluator is invoked by an external scheduler, so it must assume the
 * worst: two invocations starting together, a retry after a timeout, a process
 * killed between the alert append and the outcome record. The design is
 * therefore **idempotent, not exactly-once**:
 *
 * 1. A **lease** in durable storage makes concurrent executions mutually
 *    exclusive. It has an expiry, so a crashed holder blocks the next run only
 *    until the lease runs out.
 * 2. The alert entry carries a **dedupe key** with a unique constraint, so an
 *    evaluation that recomputes the same transition collides instead of
 *    appending a duplicate.
 * 3. The state is always **replayed from the durable history**, never kept in
 *    memory, so a retry sees what the previous attempt committed.
 *
 * The SLO itself is unchanged: this module calls the same `evaluateSlo` and
 * `evaluateAlert` as the CLI and the dashboard.
 */

import {
  alertDedupeKey,
  evaluateAlert,
  replayHistory,
  type AlertHistoryStore,
  type AlertRecord,
} from './alerting.js';
import { evaluateSlo, type SloEvaluation } from './slo.js';
import type { TelemetryStore } from './telemetry-store.js';
import type { AlertNotifier } from './notifier.js';

/** Where the evaluator was started from. */
export type EvaluationSource = 'production' | 'rehearsal';

/** What one execution achieved. */
export type EvaluationOutcome =
  'recorded' | 'no_change' | 'insufficient_data' | 'skipped_locked' | 'failed';

/** The durable record of one execution, for the health view. */
export interface EvaluationRecord {
  readonly evaluatedAt: string;
  readonly source: EvaluationSource;
  readonly outcome: EvaluationOutcome;
  readonly sloState: SloEvaluation['state'];
  readonly measuredPercent: number | null;
  readonly eligible: number;
  readonly good: number;
  readonly transition: AlertRecord['transition'] | 'none';
  readonly alertId: string | null;
  readonly durationMs: number;
  /** A safe, non-sensitive explanation. Never a path or an event payload. */
  readonly detail: string | null;
}

/** The mutual-exclusion primitive. `acquire` returns a release, or null. */
export interface EvaluationLease {
  acquire(
    holder: string,
    nowMs: number,
    ttlMs: number,
  ): Promise<{ readonly release: () => Promise<void> } | null>;
}

/** Where the execution records go. */
export interface EvaluationLog {
  append(record: EvaluationRecord): Promise<void>;
  latest(): Promise<EvaluationRecord | null>;
}

/** How long one lease is valid. Longer than any evaluation, short enough. */
export const LEASE_TTL_MS = 5 * 60 * 1000;

export interface EvaluateOnceOptions {
  readonly telemetry: TelemetryStore;
  readonly history: AlertHistoryStore;
  readonly lease: EvaluationLease;
  readonly log: EvaluationLog;
  readonly source: EvaluationSource;
  readonly now: () => number;
  /** Identifies this process as the lease holder. */
  readonly holder: string;
  readonly leaseTtlMs?: number;
  /**
   * Where a recorded alert is delivered, if anywhere.
   *
   * Optional on purpose: the history is the evidence, and a delivery is a
   * side effect that must never change the evaluation's outcome. A failing
   * notifier is reported in the record's detail and nothing else.
   */
  readonly notifier?: AlertNotifier;
}

/**
 * Runs one evaluation under the lease.
 *
 * It never throws: a storage failure becomes a `failed` record with a safe
 * detail, because a scheduler should see a non-zero exit code, not a stack
 * trace, and the alert history must be left untouched.
 */
export async function evaluateOnce(
  options: EvaluateOnceOptions,
): Promise<EvaluationRecord> {
  const startedAt = options.now();
  const lease = await options.lease.acquire(
    options.holder,
    startedAt,
    options.leaseTtlMs ?? LEASE_TTL_MS,
  );

  if (lease === null) {
    return finish(options, {
      startedAt,
      outcome: 'skipped_locked',
      slo: null,
      transition: 'none',
      alertId: null,
      detail: 'Another evaluation holds the lease.',
    });
  }

  let slo: SloEvaluation | null = null;

  try {
    const read = await options.telemetry.read();

    if (read.error !== null) {
      // An unreadable stream is not healthy: the SLO is evaluated over what
      // was read (nothing), which yields INSUFFICIENT_DATA, and the detail
      // says why without echoing a path.
      slo = evaluateSlo(read.events, startedAt);

      const state = replayHistory(await options.history.read());
      const unchanged = evaluateAlert(state, slo, {
        source: options.source,
      });

      return await finish(options, {
        startedAt,
        outcome: 'insufficient_data',
        slo,
        transition: unchanged.transition,
        alertId: unchanged.record?.alertId ?? null,
        detail: `Telemetry unavailable (${read.error.code}); no alert was opened or resolved.`,
      });
    }

    slo = evaluateSlo(read.events, startedAt);

    const state = replayHistory(await options.history.read());
    const evaluation = evaluateAlert(state, slo, { source: options.source });

    if (evaluation.record === null) {
      return await finish(options, {
        startedAt,
        outcome:
          slo.state === 'INSUFFICIENT_DATA' ? 'insufficient_data' : 'no_change',
        slo,
        transition: 'none',
        alertId: null,
        detail: null,
      });
    }

    const written = await options.history.append(evaluation.record);

    if (!written.ok) {
      return await finish(options, {
        startedAt,
        outcome: 'failed',
        slo,
        transition: 'none',
        alertId: null,
        detail: written.reason,
      });
    }

    return await finish(options, {
      startedAt,
      outcome: 'recorded',
      slo,
      transition: evaluation.transition,
      alertId: evaluation.record.alertId,
      detail:
        written.duplicate === true
          ? 'The same transition was already recorded; nothing was duplicated.'
          : await deliver(options, evaluation.record),
    });
  } catch {
    return await finish(options, {
      startedAt,
      outcome: 'failed',
      slo,
      transition: 'none',
      alertId: null,
      detail: 'The evaluation failed unexpectedly.',
    });
  } finally {
    try {
      await lease.release();
    } catch {
      // The lease expires on its own; a failed release is not fatal.
    }
  }
}

/**
 * Delivers a recorded alert, containing every failure.
 *
 * The result becomes the record's `detail`, so the outcome line says what
 * happened to the notification without turning a delivery problem into an
 * evaluation failure: the alert is already durable at this point.
 */
async function deliver(
  options: EvaluateOnceOptions,
  record: AlertRecord,
): Promise<string | null> {
  if (options.notifier === undefined) {
    return null;
  }

  try {
    const result = await options.notifier.deliver(record);

    if (result.delivered) {
      return result.reason === 'duplicate'
        ? 'The alert was already delivered.'
        : 'The alert was delivered.';
    }

    return `The alert was recorded but not delivered (${result.reason ?? 'unknown'}) after ${result.attempts} attempt(s).`;
  } catch {
    return 'The alert was recorded but the notifier failed.';
  }
}

/** Builds and stores the record, then returns it. */
async function finish(
  options: EvaluateOnceOptions,
  result: {
    readonly startedAt: number;
    readonly outcome: EvaluationOutcome;
    readonly slo: SloEvaluation | null;
    readonly transition: EvaluationRecord['transition'];
    readonly alertId: string | null;
    readonly detail: string | null;
  },
): Promise<EvaluationRecord> {
  const record: EvaluationRecord = {
    evaluatedAt: new Date(result.startedAt).toISOString(),
    source: options.source,
    outcome: result.outcome,
    sloState: result.slo?.state ?? 'INSUFFICIENT_DATA',
    measuredPercent: result.slo?.achievedPercent ?? null,
    eligible: result.slo?.eligible ?? 0,
    good: result.slo?.good ?? 0,
    transition: result.transition,
    alertId: result.alertId,
    durationMs: Math.max(0, options.now() - result.startedAt),
    detail: result.detail,
  };

  try {
    await options.log.append(record);
  } catch {
    // The outcome is also the exit code; a log failure must not hide it.
  }

  return record;
}

/** The dedupe key of an entry, re-exported so callers use one definition. */
export { alertDedupeKey };
