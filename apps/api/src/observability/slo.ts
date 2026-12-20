/**
 * The one explicit SLO, and its evaluation.
 *
 * SLO: at least 90% of eligible planning runs complete within 60 seconds,
 * over a rolling 24-hour window.
 *
 * Every choice below is a rule, not a default:
 *
 * - **Eligible** = a run with a valid `run.started` timestamp inside the
 *   window, exactly one distinct terminal event, and one valid duration. A
 *   run with no terminal event is still in flight (or was lost), and a run
 *   with contradictory terminal events is ambiguous: neither can be counted
 *   as a success, and neither can be counted as a failure either, so both are
 *   excluded and reported.
 * - **Good** = the terminal event is `run.completed` **and** the duration is
 *   at most 60 000 ms. A run that completed in 61 s is not good; a run that
 *   was stopped by a limit or timed out is not good, whatever its duration.
 * - **Threshold** = the event's own `durationMs`, which is measured on a
 *   monotonic clock in the loop. The timestamp difference is never used: it
 *   is wall-clock and can move under an NTP step.
 * - **Percentage** = good / eligible * 100, truncated to one decimal.
 * - **Minimum sample** = 10 eligible runs. Below that the state is
 *   `INSUFFICIENT_DATA`, which is neither healthy nor breached.
 * - **Window** = `[now - 24h, now]`, half-open on the left, evaluated in UTC.
 */

import {
  buildRunIndex,
  isUtcTimestamp,
  type RunIndexEntry,
} from './run-index.js';
import type { MetricEvent } from './metrics.js';

export const SLO = {
  id: 'SLO-PLAN-LATENCY-24H',
  /** The exact wording, for a report. */
  statement:
    'At least 90% of eligible production planning runs complete within 60 seconds, over a rolling 24-hour window.',
  thresholdMs: 60_000,
  targetPercent: 90,
  windowMs: 24 * 60 * 60 * 1000,
  minimumSamples: 10,
} as const;

export type SloState = 'HEALTHY' | 'BREACHED' | 'INSUFFICIENT_DATA';

/** Why a run in the window was not counted. */
export interface SloExclusions {
  /** No terminal event yet: in flight, or lost. */
  readonly inFlight: number;
  /** Contradictory terminal events. */
  readonly ambiguous: number;
  /** A terminal event without a usable duration. */
  readonly invalidDuration: number;
}

export interface SloEvaluation {
  readonly sloId: string;
  readonly state: SloState;
  /** Whole percent of good runs, one decimal, or null without a sample. */
  readonly achievedPercent: number | null;
  readonly targetPercent: number;
  readonly eligible: number;
  readonly good: number;
  readonly slow: number;
  readonly failed: number;
  readonly exclusions: SloExclusions;
  readonly minimumSamples: number;
  readonly thresholdMs: number;
  readonly windowStart: string;
  readonly windowEnd: string;
  /** Why the state is INSUFFICIENT_DATA, when it is. */
  readonly reason: string | null;
}

function withinWindow(run: RunIndexEntry, from: number, to: number): boolean {
  const startedAt = Date.parse(run.startedAt);

  return startedAt >= from && startedAt <= to;
}

/** Evaluates the SLO at one instant. Pure: the same input gives the same output. */
export function evaluateSlo(
  events: readonly MetricEvent[],
  nowMs: number,
): SloEvaluation {
  const windowEnd = nowMs;
  const windowStart = nowMs - SLO.windowMs;
  const runs = buildRunIndex(events).filter((run) =>
    withinWindow(run, windowStart, windowEnd),
  );

  let good = 0;
  let slow = 0;
  let failed = 0;
  const exclusions = { inFlight: 0, ambiguous: 0, invalidDuration: 0 };

  for (const run of runs) {
    if (run.terminals.length === 0) {
      exclusions.inFlight += 1;

      continue;
    }

    if (!run.settled) {
      exclusions.ambiguous += 1;

      continue;
    }

    if (run.durationMs === null) {
      exclusions.invalidDuration += 1;

      continue;
    }

    if (run.terminals[0] !== 'run.completed') {
      failed += 1;

      continue;
    }

    if (run.durationMs <= SLO.thresholdMs) {
      good += 1;
    } else {
      slow += 1;
    }
  }

  const eligible = good + slow + failed;
  const achievedPercent =
    eligible === 0 ? null : Math.floor((good / eligible) * 1000) / 10;

  const state: SloState =
    eligible < SLO.minimumSamples
      ? 'INSUFFICIENT_DATA'
      : (achievedPercent ?? 0) >= SLO.targetPercent
        ? 'HEALTHY'
        : 'BREACHED';

  return {
    sloId: SLO.id,
    state,
    achievedPercent,
    targetPercent: SLO.targetPercent,
    eligible,
    good,
    slow,
    failed,
    exclusions,
    minimumSamples: SLO.minimumSamples,
    thresholdMs: SLO.thresholdMs,
    windowStart: new Date(windowStart).toISOString(),
    windowEnd: new Date(windowEnd).toISOString(),
    reason:
      state !== 'INSUFFICIENT_DATA'
        ? null
        : `Only ${eligible} eligible run(s) in the window; ${SLO.minimumSamples} are needed to evaluate the SLO.`,
  };
}

/** Whether a run's start is a valid timestamp, re-exported for the reader. */
export { isUtcTimestamp };
