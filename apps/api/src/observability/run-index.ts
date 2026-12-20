/**
 * One entry per run, from the flat event stream.
 *
 * Run-level rules live here once, so the metrics snapshot and the SLO cannot
 * drift apart: both read the same index, built by the same rules.
 *
 * The rules, and why:
 *
 * - A run exists only if it has a `run.started` event with a valid UTC
 *   timestamp. A span without its start is not a plan.
 * - Its terminal outcome is known only if it has exactly **one** distinct
 *   terminal event. Two different terminal events contradict each other, so
 *   the run is ambiguous: it is marked so and excluded from duration-based
 *   metrics rather than resolved by guessing.
 * - Its duration is usable only if that terminal event recorded exactly one
 *   valid, non-negative integer `durationMs`.
 * - Events are keyed by run id, never by their position, so the order of the
 *   stream cannot change the result.
 */

import type { MetricEvent } from './metrics.js';

export const TERMINAL_EVENT_NAMES = [
  'run.completed',
  'run.incomplete',
  'run.failed',
  'run.timed_out',
  'run.stopped_by_limit',
] as const;

export type TerminalEventName = (typeof TERMINAL_EVENT_NAMES)[number];

export interface RunIndexEntry {
  readonly runId: string;
  /** The first valid `run.started` timestamp. */
  readonly startedAt: string;
  /** Distinct terminal event names, in first-seen order. */
  readonly terminals: readonly string[];
  /** The timestamp of the first terminal event, or null. */
  readonly terminatedAt: string | null;
  /** The duration, only when it is unambiguous. */
  readonly durationMs: number | null;
  /** Why the duration is not usable. Null when it is. */
  readonly durationProblem:
    'MISSING_TERMINAL' | 'AMBIGUOUS_TERMINAL' | 'INVALID_DURATION' | null;
  /** True when exactly one terminal event is known. */
  readonly settled: boolean;
}

const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function isUtcTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    UTC_TIMESTAMP.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

export function isTerminalEventName(name: string): name is TerminalEventName {
  return (TERMINAL_EVENT_NAMES as readonly string[]).includes(name);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

interface MutableEntry {
  start: string;
  terminals: string[];
  firstTerminalAt: string | null;
  durations: number[];
  invalidDuration: boolean;
}

/** Builds the run index. One pass, keyed by run id. */
export function buildRunIndex(events: readonly MetricEvent[]): RunIndexEntry[] {
  const runs = new Map<string, MutableEntry>();

  for (const event of events) {
    const runId = event.runId;

    if (runId === undefined) {
      continue;
    }

    const existing = runs.get(runId);

    if (event.eventName === 'run.started') {
      if (!isUtcTimestamp(event.timestamp)) {
        continue;
      }

      // A repeated start never moves the run: the first valid one wins, so a
      // duplicate cannot re-bucket the plan into another hour.
      if (existing === undefined) {
        runs.set(runId, {
          start: event.timestamp,
          terminals: [],
          firstTerminalAt: null,
          durations: [],
          invalidDuration: false,
        });
      }

      continue;
    }

    if (existing === undefined) {
      // An orphan: a span before any start. It is not a run.
      continue;
    }

    if (!isTerminalEventName(event.eventName)) {
      continue;
    }

    existing.terminals.push(event.eventName);
    existing.firstTerminalAt ??= event.timestamp;

    if (event.durationMs === undefined) {
      existing.invalidDuration = true;
    } else if (isNonNegativeInteger(event.durationMs)) {
      existing.durations.push(event.durationMs);
    } else {
      existing.invalidDuration = true;
    }
  }

  return [...runs.entries()].map(([runId, entry]) => {
    const terminals = [...new Set(entry.terminals)];
    const settled = terminals.length === 1;
    // A repeated terminal event with the same duration is a duplicate, not a
    // contradiction: only genuinely different durations make it ambiguous.
    const distinctDurations = [...new Set(entry.durations)];
    const durationProblem: RunIndexEntry['durationProblem'] = !settled
      ? terminals.length === 0
        ? 'MISSING_TERMINAL'
        : 'AMBIGUOUS_TERMINAL'
      : entry.invalidDuration ||
          distinctDurations.length !== 1 ||
          entry.durations.length !== entry.terminals.length
        ? 'INVALID_DURATION'
        : null;

    return {
      runId,
      startedAt: entry.start,
      terminals,
      terminatedAt: entry.firstTerminalAt,
      durationMs:
        durationProblem === null ? (distinctDurations[0] as number) : null,
      durationProblem,
      settled,
    };
  });
}
