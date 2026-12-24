/**
 * Measuring one request: from `request.opened` to `plan.saved`.
 *
 * This is a **pure** function over events, like `metrics.ts`: no clock, no
 * file system, no database, no mutation of its input, deterministic output.
 *
 * The measure PA#5 criterion 4 asks for is
 * `plan.saved.timestamp - request.opened.timestamp`, per request, in both
 * modes. The rules that make it honest:
 *
 * - Events are paired **only** by `requestId`. A Save is never matched to
 *   another request's open, however close in time they are.
 * - The mode must agree between the pair. A request opened as `manual` and
 *   saved as `agent` is reported as a mismatch, not counted in either mode.
 * - A pair with no open, no Save, more than one of either, or a Save before its
 *   open is **excluded and reported**. It is never filled with `0`.
 * - Only successfully saved requests are in the completed sample: an abandoned
 *   or failed request has no `plan.saved` event, so it cannot inflate a
 *   completion time.
 * - The two modes are summarised **separately**, never pooled into one
 *   unlabelled average.
 * - The raw per-request measurements are kept, so a single number can be
 *   checked against the events it came from.
 */

import type { TelemetryEvent, TelemetryMode } from './event.js';

/** Why a request could not be measured. */
export type RequestIssueCode =
  /** A `plan.saved` with no `request.opened` for its request id. */
  | 'MISSING_OPEN'
  /** An open request that was never saved: abandoned, failed or still open. */
  | 'MISSING_SAVE'
  /** More than one event of one kind for one request id. */
  | 'DUPLICATE_EVENT'
  /** The open and the Save disagree about the mode. */
  | 'MODE_MISMATCH'
  /** The Save timestamp is earlier than the open timestamp. */
  | 'NEGATIVE_DURATION'
  /** A lifecycle event whose timestamp is not a valid UTC instant. */
  | 'INVALID_TIMESTAMP';

/** One measured request, or the reason it is not measured. */
export interface RequestMeasurement {
  readonly requestId: string;
  /** The mode of the pair, when both agree; the open's mode otherwise. */
  readonly mode: TelemetryMode | null;
  /** The plan the Save published, when the event carried one. */
  readonly planId: string | null;
  readonly openedAt: string;
  readonly savedAt: string;
  /** Whole milliseconds, always positive. */
  readonly durationMs: number;
}

/** A request that is excluded, with every reason it is. */
export interface ExcludedRequest {
  readonly requestId: string;
  readonly issues: readonly RequestIssueCode[];
}

/** The summary of one mode. */
export interface ModeSummary {
  readonly mode: TelemetryMode;
  /** How many requests are measured in this mode. */
  readonly measured: number;
  /** The median duration, or null when nothing was measured. */
  readonly medianMs: number | null;
  /** The mean duration, or null when nothing was measured. */
  readonly meanMs: number | null;
  readonly minMs: number | null;
  readonly maxMs: number | null;
}

export interface RequestLifecycleReport {
  /** Every measured request, in request-id order, with its raw duration. */
  readonly measurements: readonly RequestMeasurement[];
  /** Every request that could not be measured, and why. */
  readonly excluded: readonly ExcludedRequest[];
  /** Per mode, never pooled. A mode with no measurement reports nulls. */
  readonly byMode: readonly ModeSummary[];
  /**
   * The rubric's headline ratio: median agent time / median manual time.
   *
   * It is null unless both modes have a median, and it is a ratio of medians,
   * not the median of ratios: it is exactly the number the criterion asks for.
   */
  readonly agentOverManualMedian: number | null;
}

const MODES: readonly TelemetryMode[] = ['agent', 'manual'];

/**
 * A lifecycle event's instant, or null when its timestamp is not a valid UTC
 * ISO 8601 instant.
 *
 * Only the format the recorder writes is accepted: a local offset would make
 * two events of one request incomparable, so it is rejected rather than
 * guessed at.
 */
function instantOf(event: TelemetryEvent): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(event.timestamp)) {
    return null;
  }

  const parsed = Date.parse(event.timestamp);

  return Number.isNaN(parsed) ? null : parsed;
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }

  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);

  return sorted.length % 2 === 1
    ? sorted[middle]!
    : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
}

function summarise(
  mode: TelemetryMode,
  durations: readonly number[],
): ModeSummary {
  if (durations.length === 0) {
    return {
      mode,
      measured: 0,
      medianMs: null,
      meanMs: null,
      minMs: null,
      maxMs: null,
    };
  }

  const total = durations.reduce((sum, value) => sum + value, 0);

  return {
    mode,
    measured: durations.length,
    medianMs: median(durations),
    meanMs: Math.round(total / durations.length),
    minMs: Math.min(...durations),
    maxMs: Math.max(...durations),
  };
}

/**
 * Pairs the lifecycle events of every request and measures the completed ones.
 *
 * Events of other kinds are ignored: a run span is not a request boundary.
 */
export function measureRequestLifecycle(
  events: readonly TelemetryEvent[],
): RequestLifecycleReport {
  const opens = new Map<string, TelemetryEvent[]>();
  const saves = new Map<string, TelemetryEvent[]>();

  for (const event of events) {
    if (
      event.eventName !== 'request.opened' &&
      event.eventName !== 'plan.saved'
    ) {
      continue;
    }

    // A lifecycle event without an id cannot be paired with anything. It is
    // not silently dropped into a bucket named "undefined": the builder
    // already refuses to write one, so one here means a hand-written or
    // corrupted line, and it is reported under its own visible id.
    const requestId = event.requestId ?? '<missing-request-id>';
    const bucket = event.eventName === 'request.opened' ? opens : saves;
    const list = bucket.get(requestId);

    if (list === undefined) {
      bucket.set(requestId, [event]);
    } else {
      list.push(event);
    }
  }

  const measurements: RequestMeasurement[] = [];
  const excluded: ExcludedRequest[] = [];

  const requestIds = [...new Set([...opens.keys(), ...saves.keys()])].sort();

  for (const requestId of requestIds) {
    const openEvents = opens.get(requestId) ?? [];
    const saveEvents = saves.get(requestId) ?? [];
    const issues = new Set<RequestIssueCode>();

    if (openEvents.length === 0) {
      issues.add('MISSING_OPEN');
    }

    if (saveEvents.length === 0) {
      issues.add('MISSING_SAVE');
    }

    if (openEvents.length > 1 || saveEvents.length > 1) {
      issues.add('DUPLICATE_EVENT');
    }

    const open = openEvents[0];
    const save = saveEvents[0];

    if (open === undefined || save === undefined) {
      excluded.push({ requestId, issues: [...issues].sort() });

      continue;
    }

    const openedAt = instantOf(open);
    const savedAt = instantOf(save);

    if (openedAt === null || savedAt === null) {
      issues.add('INVALID_TIMESTAMP');
    }

    if (open.mode !== save.mode) {
      issues.add('MODE_MISMATCH');
    }

    if (openedAt !== null && savedAt !== null && savedAt - openedAt <= 0) {
      // Zero is as unusable as negative: two events of one request cannot
      // share an instant, and a zero would silently flatter the median.
      issues.add('NEGATIVE_DURATION');
    }

    if (issues.size > 0) {
      excluded.push({ requestId, issues: [...issues].sort() });

      continue;
    }

    measurements.push({
      requestId,
      mode: open.mode,
      planId: save.planId ?? null,
      openedAt: open.timestamp,
      savedAt: save.timestamp,
      durationMs: (savedAt as number) - (openedAt as number),
    });
  }

  const byMode = MODES.map((mode) =>
    summarise(
      mode,
      measurements
        .filter((measurement) => measurement.mode === mode)
        .map((measurement) => measurement.durationMs),
    ),
  );

  const agentMedian = byMode.find((entry) => entry.mode === 'agent')?.medianMs;
  const manualMedian = byMode.find(
    (entry) => entry.mode === 'manual',
  )?.medianMs;

  return {
    measurements,
    excluded,
    byMode,
    agentOverManualMedian:
      agentMedian === null ||
      agentMedian === undefined ||
      manualMedian === null ||
      manualMedian === undefined ||
      manualMedian === 0
        ? null
        : agentMedian / manualMedian,
  };
}
