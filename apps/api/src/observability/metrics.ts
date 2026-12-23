/**
 * Metrics over the telemetry event stream.
 *
 * This module is a pure function over events that were already parsed and
 * already redacted: no database, no network, no file system, no model. The
 * same events always produce the same snapshot, and the input is never
 * mutated.
 *
 * Every metric is derived from the real event catalog
 * (`observability/event.ts`). When an event does not carry what a metric
 * needs, the metric is reported as unavailable with a reason, never as zero
 * and never as an estimate.
 *
 * Data-quality problems are counted, never repaired: a run with two terminal
 * events is ambiguous, so it is excluded from ambiguous metrics and reported,
 * rather than resolved by guessing.
 */

import { costOfUsage, PRICING_TABLE_VERSION } from './pricing.js';

/** One parsed event, as this module needs it. */
export interface MetricEvent {
  readonly timestamp: string;
  readonly eventName: string;
  readonly runId?: string;
  readonly durationMs?: number;
  readonly status?: string;
  readonly attributes: Readonly<
    Record<string, string | number | boolean | null>
  >;
}

/** A count of one kind of data-quality problem. */
export interface QualityIssue {
  readonly code: QualityIssueCode;
  readonly count: number;
}

export type QualityIssueCode =
  | 'MALFORMED_EVENT'
  | 'UNKNOWN_EVENT_NAME'
  | 'MISSING_TIMESTAMP'
  | 'INVALID_TIMESTAMP'
  | 'MISSING_RUN_ID'
  | 'ORPHAN_RUN_EVENT'
  | 'DUPLICATE_RUN_START'
  | 'DUPLICATE_TERMINAL_EVENT'
  | 'MULTIPLE_TERMINAL_EVENTS'
  | 'MISSING_TERMINAL_EVENT'
  | 'INVALID_DURATION';

/** One UTC hour bucket. */
export interface HourBucket {
  /** `YYYY-MM-DDTHH`, in UTC. */
  readonly hourUtc: string;
  readonly plans: number;
}

/** A percentile summary. `null` when there is no usable sample. */
export interface DurationSummary {
  readonly samples: number;
  readonly p50: number | null;
  readonly p90: number | null;
}

export interface ToolStructureMetrics {
  /** Every tool-call completion span: the denominator. */
  readonly total: number;
  /** Argument structure valid **and** output structure valid: the numerator. */
  readonly valid: number;
  readonly invalid: number;
  /** A completion event with no verdict recorded. Never counted as valid. */
  readonly unknown: number;
  /**
   * Started spans with no matching completion.
   *
   * They are reported apart because the stream cannot pair them: the events
   * carry no span id, so a started span without a completion is not a verdict
   * at all. It is never counted as valid, and it never enters the rate's
   * denominator, which stays "calls that reported a verdict".
   */
  readonly startedWithoutCompletion: number;
  /** `valid / total`, or null when nothing was observed. */
  readonly rate: number | null;
  readonly argumentValid: number;
  readonly argumentInvalid: number;
  readonly outputValid: number;
  readonly outputInvalid: number;
  readonly outputUnknown: number;
}

export interface RepairMetrics {
  /** Distinct (run, round) pairs that were requested. */
  readonly total: number;
  readonly runsWithRepair: number;
  /** Runs that reached a terminal event: the denominator of the average. */
  readonly eligibleRuns: number;
  readonly averagePerEligibleRun: number | null;
  readonly exhaustedRuns: number;
}

export interface ValidatorMetrics {
  /** Validator executions that rejected (one per event). */
  readonly rejectedExecutions: number;
  /** Distinct runs with at least one rejection. */
  readonly rejectedRuns: number;
  readonly passedExecutions: number;
  /** Sum of `violationCount` over distinct rejection events. */
  readonly violationInstances: number;
  /** Distinct rule codes, each counted once per run. */
  readonly byCode: Readonly<Record<string, number>>;
}

export interface LimitMetrics {
  readonly total: number;
  readonly byLimit: Readonly<Record<string, number>>;
}

export interface ModelCallMetrics {
  readonly total: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly timedOut: number;
  /** Summed over succeeded calls that reported usage. */
  readonly promptTokens: number | null;
  readonly completionTokens: number | null;
  readonly totalTokens: number | null;
}

/** A metric that cannot be computed from the available data. */
export interface UnavailableMetric {
  readonly available: false;
  readonly reason: string;
}

export interface ModelSpendMetrics {
  readonly available: boolean;
  readonly reason: string;
  /** Integer micro-USD of priced calls, or null when none could be priced. */
  readonly costMicros: number | null;
  readonly currency: 'USD';
  readonly tableVersion: string;
  /** Calls that reported usage and were priced. */
  readonly pricedCalls: number;
  /** Calls that reported no usable usage: never counted as zero cost. */
  readonly unpricedCalls: number;
  /** Models seen in the stream that the table does not list. */
  readonly unknownModels: readonly string[];
  /** Per-model breakdown, so one model's spend cannot be read as another's. */
  readonly byModel: readonly {
    readonly model: string;
    readonly calls: number;
    readonly promptTokens: number | null;
    readonly completionTokens: number | null;
    readonly costMicros: number | null;
  }[];
}

export interface RunStatusCounts {
  readonly completed: number;
  readonly incomplete: number;
  readonly failed: number;
  readonly timedOut: number;
  readonly stoppedByLimit: number;
  /** Runs with no terminal event, or with more than one. */
  readonly unknown: number;
}

export interface MetricsSnapshot {
  readonly schemaVersion: 1;
  readonly eventCount: number;
  readonly runCount: number;
  readonly plansPerHour: readonly HourBucket[];
  readonly planDurationMs: DurationSummary;
  readonly successfulPlanDurationMs: DurationSummary;
  readonly runStatuses: RunStatusCounts;
  readonly toolStructure: ToolStructureMetrics;
  readonly repairs: RepairMetrics;
  readonly validator: ValidatorMetrics;
  readonly limits: LimitMetrics;
  readonly modelCalls: ModelCallMetrics;
  readonly modelSpend: ModelSpendMetrics;
  readonly dataQuality: {
    readonly complete: boolean;
    readonly issues: readonly QualityIssue[];
  };
}

/** The percentile method: nearest-rank on the sorted sample. */
export const PERCENTILE_METHOD =
  'nearest-rank: p(q) = the ceil(q * n)-th smallest value, 1-based';

/**
 * The nearest-rank percentile of a sample.
 *
 * It is defined for every n >= 1 and needs no interpolation, so p50 and p90
 * are always actual observed durations rather than invented in-between
 * values. An empty sample has no percentile: `null`, never 0.
 */
export function percentile(
  values: readonly number[],
  q: number,
): number | null {
  if (values.length === 0 || q <= 0 || q > 1) {
    return null;
  }

  const sorted = [...values].sort((left, right) => left - right);
  const rank = Math.ceil(q * sorted.length);

  return sorted[rank - 1] ?? null;
}

function summarize(values: readonly number[]): DurationSummary {
  return {
    samples: values.length,
    p50: percentile(values, 0.5),
    p90: percentile(values, 0.9),
  };
}

const TERMINAL_EVENTS = [
  'run.completed',
  'run.incomplete',
  'run.failed',
  'run.timed_out',
  'run.stopped_by_limit',
] as const;

const TOOL_COMPLETION_EVENTS = [
  'tool.call.succeeded',
  'tool.call.failed',
  'tool.call.timed_out',
] as const;

const MODEL_COMPLETION_EVENTS = [
  'model.call.succeeded',
  'model.call.failed',
  'model.call.timed_out',
] as const;

const KNOWN_EVENT_NAMES: ReadonlySet<string> = new Set([
  'run.started',
  ...TERMINAL_EVENTS,
  'model.call.started',
  ...MODEL_COMPLETION_EVENTS,
  'tool.call.started',
  ...TOOL_COMPLETION_EVENTS,
  'repair.round.started',
  'repair.round.succeeded',
  'repair.round.failed',
  'repair.exhausted',
  'validator.started',
  'validator.passed',
  'validator.rejected',
]);

const isTerminal = (name: string): boolean =>
  (TERMINAL_EVENTS as readonly string[]).includes(name);

/** ISO 8601 UTC with milliseconds: the only timestamp format accepted. */
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function isUtcTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    UTC_TIMESTAMP.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** The attribute as a string, or undefined. Never coerced from an object. */
function attribute(
  event: MetricEvent,
  key: string,
): string | number | boolean | null | undefined {
  const value = event.attributes[key];

  return typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value === null
    ? value
    : undefined;
}

/**
 * Aggregates a stream of parsed events into one snapshot.
 *
 * Every event is visited once, in the given order, but no metric depends on
 * that order: run-level facts are keyed by run id and time-based facts are
 * bucketed by their own UTC timestamp.
 */
export function aggregateMetrics(
  events: readonly MetricEvent[],
): MetricsSnapshot {
  const issues = new Map<QualityIssueCode, number>();
  const issue = (code: QualityIssueCode): void => {
    issues.set(code, (issues.get(code) ?? 0) + 1);
  };

  // --- Run-level facts, one entry per run id. -------------------------
  const started = new Map<string, string>(); // runId -> first start timestamp
  const terminals = new Map<string, string[]>(); // runId -> terminal names
  const durations = new Map<string, number[]>(); // runId -> terminal durations

  // --- Span-level tallies. -------------------------------------------
  let toolStartedSpans = 0;
  let toolTotal = 0;
  let toolValid = 0;
  let toolInvalid = 0;
  let toolUnknown = 0;
  let argumentValid = 0;
  let argumentInvalid = 0;
  let outputValid = 0;
  let outputInvalid = 0;
  let outputUnknown = 0;

  const repairPairs = new Set<string>();
  const repairRuns = new Set<string>();
  const exhaustedRuns = new Set<string>();

  let validatorRejectedExecutions = 0;
  let validatorPassedExecutions = 0;
  let violationInstances = 0;
  const validatorRejectedRuns = new Set<string>();
  const seenCodePerRun = new Set<string>();
  const codeCounts = new Map<string, number>();

  const limitCounts = new Map<string, number>();
  let limitTotal = 0;

  let modelTotal = 0;
  let modelSucceeded = 0;
  let modelFailed = 0;
  let modelTimedOut = 0;
  let promptTokens: number | null = null;
  let completionTokens: number | null = null;
  let totalTokens: number | null = null;
  // Per model key: the tokens it reported and the calls it made.
  const modelUsage = new Map<
    string,
    { calls: number; prompt: number | null; completion: number | null }
  >();

  const addTokens = (
    current: number | null,
    value: string | number | boolean | null | undefined,
  ): number | null =>
    isNonNegativeInteger(value) ? (current ?? 0) + value : current;

  for (const event of events) {
    if (!KNOWN_EVENT_NAMES.has(event.eventName)) {
      issue('UNKNOWN_EVENT_NAME');
      continue;
    }

    const hasTimestamp = isUtcTimestamp(event.timestamp);

    if (!hasTimestamp) {
      issue(
        event.timestamp === undefined || event.timestamp === ''
          ? 'MISSING_TIMESTAMP'
          : 'INVALID_TIMESTAMP',
      );
    }

    const runId = event.runId;

    if (runId === undefined) {
      // A span with no run cannot be correlated. Run-level events without an
      // id are counted only as a quality problem, never as a plan.
      issue('MISSING_RUN_ID');
    } else if (event.eventName !== 'run.started' && !started.has(runId)) {
      issue('ORPHAN_RUN_EVENT');
    }

    // --- Run lifecycle ------------------------------------------------
    if (event.eventName === 'run.started') {
      if (runId === undefined) {
        continue;
      }

      if (!hasTimestamp) {
        // Without a start time the run cannot be placed in an hour bucket.
        continue;
      }

      if (started.has(runId)) {
        issue('DUPLICATE_RUN_START');
        continue;
      }

      started.set(runId, event.timestamp);

      continue;
    }

    if (isTerminal(event.eventName)) {
      if (runId === undefined) {
        continue;
      }

      const names = terminals.get(runId) ?? [];

      names.push(event.eventName);
      terminals.set(runId, names);

      if (names.filter((name) => name === event.eventName).length > 1) {
        issue('DUPLICATE_TERMINAL_EVENT');
      }

      if (new Set(names).size > 1) {
        issue('MULTIPLE_TERMINAL_EVENTS');
      }
      if (event.durationMs === undefined) {
        issue('INVALID_DURATION');
      } else if (isNonNegativeInteger(event.durationMs)) {
        durations.set(runId, [
          ...(durations.get(runId) ?? []),
          event.durationMs,
        ]);
      } else {
        issue('INVALID_DURATION');
      }

      // --- Limit stops: only a run that was actually cut off. ---------
      if (
        event.eventName === 'run.stopped_by_limit' ||
        event.eventName === 'run.timed_out'
      ) {
        limitTotal += 1;

        // `run.timed_out` is the time limit; it has no `limit` attribute.
        const limit =
          event.eventName === 'run.timed_out'
            ? 'TIMEOUT'
            : typeof attribute(event, 'limit') === 'string'
              ? String(attribute(event, 'limit'))
              : 'UNSPECIFIED';

        limitCounts.set(limit, (limitCounts.get(limit) ?? 0) + 1);
      }

      continue;
    }

    // --- Tool calls ---------------------------------------------------
    if (event.eventName === 'tool.call.started') {
      toolStartedSpans += 1;

      continue;
    }

    if (
      (TOOL_COMPLETION_EVENTS as readonly string[]).includes(event.eventName)
    ) {
      toolTotal += 1;

      const argumentsVerdict = attribute(event, 'argumentStructure');
      const outputVerdict = attribute(event, 'outputStructure');

      if (argumentsVerdict === 'valid') {
        argumentValid += 1;
      } else if (argumentsVerdict === 'invalid') {
        argumentInvalid += 1;
      } else {
        issue('MALFORMED_EVENT');
      }

      if (outputVerdict === 'valid') {
        outputValid += 1;
      } else if (outputVerdict === 'invalid') {
        outputInvalid += 1;
      } else {
        outputUnknown += 1;
      }

      // A missing verdict is unknown, never valid.
      if (argumentsVerdict === 'valid' && outputVerdict === 'valid') {
        toolValid += 1;
      } else if (
        argumentsVerdict === undefined ||
        argumentsVerdict === null ||
        outputVerdict === undefined ||
        outputVerdict === null
      ) {
        toolUnknown += 1;
      } else {
        toolInvalid += 1;
      }

      continue;
    }

    // --- Model calls --------------------------------------------------
    if (
      (MODEL_COMPLETION_EVENTS as readonly string[]).includes(event.eventName)
    ) {
      modelTotal += 1;

      if (event.eventName === 'model.call.succeeded') {
        modelSucceeded += 1;
        const prompt = attribute(event, 'promptTokens');
        const completion = attribute(event, 'completionTokens');
        promptTokens = addTokens(promptTokens, prompt);
        completionTokens = addTokens(completionTokens, completion);
        totalTokens = addTokens(totalTokens, attribute(event, 'totalTokens'));

        // The model key is what a price is looked up by. An event without one
        // is kept under an explicit key so its tokens are still counted, and
        // it can never be priced as some other model.
        const model = attribute(event, 'model');
        const key =
          typeof model === 'string' && model !== '' ? model : 'unknown';
        const entry = modelUsage.get(key) ?? {
          calls: 0,
          prompt: null,
          completion: null,
        };
        modelUsage.set(key, {
          calls: entry.calls + 1,
          prompt: addTokens(entry.prompt, prompt),
          completion: addTokens(entry.completion, completion),
        });
      } else if (event.eventName === 'model.call.failed') {
        modelFailed += 1;
      } else {
        modelTimedOut += 1;
      }

      continue;
    }

    // --- Repair rounds --------------------------------------------------
    if (event.eventName === 'repair.round.started') {
      const round = attribute(event, 'repairRound');

      if (runId !== undefined && isNonNegativeInteger(round)) {
        repairPairs.add(`${runId}#${round}`);
        repairRuns.add(runId);
      }

      continue;
    }

    if (event.eventName === 'repair.exhausted') {
      if (runId !== undefined) {
        exhaustedRuns.add(runId);
      }

      continue;
    }

    // --- Validator ------------------------------------------------------
    if (event.eventName === 'validator.passed') {
      validatorPassedExecutions += 1;

      continue;
    }

    if (event.eventName === 'validator.rejected') {
      validatorRejectedExecutions += 1;

      const violations = attribute(event, 'violationCount');

      if (isNonNegativeInteger(violations)) {
        violationInstances += violations;
      }

      const codes = attribute(event, 'ruleCodes');

      if (runId !== undefined) {
        validatorRejectedRuns.add(runId);

        for (const code of String(codes ?? '')
          .split(',')
          .filter((token) => token !== '')) {
          // Once per run and code: a repeated rejection must not double count.
          if (!seenCodePerRun.has(`${runId}#${code}`)) {
            seenCodePerRun.add(`${runId}#${code}`);
            codeCounts.set(code, (codeCounts.get(code) ?? 0) + 1);
          }
        }
      }
    }
  }

  // --- Plans per hour: one bucket per started run, counted once. -------
  const buckets = new Map<string, number>();

  for (const timestamp of started.values()) {
    const hourUtc = timestamp.slice(0, 13);

    buckets.set(hourUtc, (buckets.get(hourUtc) ?? 0) + 1);
  }

  const plansPerHour: HourBucket[] = [...buckets.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([hourUtc, plans]) => ({ hourUtc, plans }));

  // --- Durations: only unambiguous runs. -------------------------------
  const allDurations: number[] = [];
  const successfulDurations: number[] = [];

  for (const [runId, names] of terminals) {
    const recorded = durations.get(runId) ?? [];
    const distinct = new Set(names);

    // One terminal event with a valid duration, or nothing: a run with
    // several terminal events is ambiguous and is reported, not guessed.
    if (distinct.size !== 1 || recorded.length !== 1) {
      continue;
    }

    const value = recorded[0] as number;

    allDurations.push(value);

    if (names[0] === 'run.completed') {
      successfulDurations.push(value);
    }
  }

  // A started span with no completion has no verdict: it is reported apart,
  // never counted as valid and never added to the rate's denominator, because
  // the events carry no span id that could pair the two.
  const startedWithoutCompletion = Math.max(0, toolStartedSpans - toolTotal);

  // --- Run statuses ---------------------------------------------------
  const runStatuses = {
    completed: 0,
    incomplete: 0,
    failed: 0,
    timedOut: 0,
    stoppedByLimit: 0,
    unknown: 0,
  };

  for (const runId of started.keys()) {
    const names = [...new Set(terminals.get(runId) ?? [])];

    if (names.length !== 1) {
      if (names.length === 0) {
        issue('MISSING_TERMINAL_EVENT');
      } else {
        issue('MULTIPLE_TERMINAL_EVENTS');
      }

      runStatuses.unknown += 1;

      continue;
    }

    const name = names[0];

    if (name === 'run.completed') {
      runStatuses.completed += 1;
    } else if (name === 'run.incomplete') {
      runStatuses.incomplete += 1;
    } else if (name === 'run.failed') {
      runStatuses.failed += 1;
    } else if (name === 'run.timed_out') {
      runStatuses.timedOut += 1;
    } else if (name === 'run.stopped_by_limit') {
      runStatuses.stoppedByLimit += 1;
    }
  }

  // --- Assemble -------------------------------------------------------
  const eligibleRuns = started.size - runStatuses.unknown;

  const sortedIssues: QualityIssue[] = [...issues.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([code, count]) => ({ code, count }));

  return {
    schemaVersion: 1,
    eventCount: events.length,
    runCount: started.size,
    plansPerHour,
    planDurationMs: summarize(allDurations),
    successfulPlanDurationMs: summarize(successfulDurations),
    runStatuses,
    toolStructure: {
      total: toolTotal,
      valid: toolValid,
      invalid: toolInvalid,
      unknown: toolUnknown,
      startedWithoutCompletion,
      rate: toolTotal === 0 ? null : toolValid / toolTotal,
      argumentValid,
      argumentInvalid,
      outputValid,
      outputInvalid,
      outputUnknown,
    },
    repairs: {
      total: repairPairs.size,
      runsWithRepair: repairRuns.size,
      eligibleRuns,
      averagePerEligibleRun:
        eligibleRuns === 0 ? null : repairPairs.size / eligibleRuns,
      exhaustedRuns: exhaustedRuns.size,
    },
    validator: {
      rejectedExecutions: validatorRejectedExecutions,
      rejectedRuns: validatorRejectedRuns.size,
      passedExecutions: validatorPassedExecutions,
      violationInstances,
      byCode: Object.fromEntries(
        [...codeCounts.entries()].sort(([left], [right]) =>
          left < right ? -1 : left > right ? 1 : 0,
        ),
      ),
    },
    limits: {
      total: limitTotal,
      byLimit: Object.fromEntries(
        [...limitCounts.entries()].sort(([left], [right]) =>
          left < right ? -1 : left > right ? 1 : 0,
        ),
      ),
    },
    modelCalls: {
      total: modelTotal,
      succeeded: modelSucceeded,
      failed: modelFailed,
      timedOut: modelTimedOut,
      promptTokens,
      completionTokens,
      totalTokens,
    },
    modelSpend: spendMetrics(modelUsage),
    dataQuality: {
      complete: sortedIssues.length === 0,
      issues: sortedIssues,
    },
  };
}

/** The metrics that cannot be computed from the current event schema. */
export function unavailableMetrics(): readonly UnavailableMetric[] {
  // Spend is now computable for a listed model with reported input and output
  // tokens; what the stream cannot carry is the price of an unlisted model.
  return [
    {
      available: false,
      reason: `Model spend for a model absent from pricing table ${PRICING_TABLE_VERSION}: no price is guessed for it.`,
    },
  ];
}

/**
 * Spend from the per-model usage of the stream.
 *
 * It uses the same events as the token totals, grouped by model, so the two
 * can never disagree and no call is counted twice. A call whose tokens cannot
 * be split into input and output is `unpricedCalls`, not a zero: the table
 * charges the two differently, so pricing the total as one of them would be
 * an invented number.
 */
function spendMetrics(
  modelUsage: ReadonlyMap<
    string,
    { calls: number; prompt: number | null; completion: number | null }
  >,
): ModelSpendMetrics {
  let costMicros: number | null = null;
  let pricedCalls = 0;
  let unpricedCalls = 0;
  const unknownModels: string[] = [];
  const byModel: ModelSpendMetrics['byModel'][number][] = [];

  for (const [model, usage] of [...modelUsage.entries()].sort(
    ([left], [right]) => (left < right ? -1 : left > right ? 1 : 0),
  )) {
    const cost = costOfUsage(model, {
      promptTokens: usage.prompt,
      completionTokens: usage.completion,
    });

    if (cost.available) {
      costMicros = (costMicros ?? 0) + cost.micros;
      pricedCalls += usage.calls;
    } else if (cost.reason === 'UNKNOWN_MODEL') {
      unknownModels.push(model);
      unpricedCalls += usage.calls;
    } else {
      unpricedCalls += usage.calls;
    }

    byModel.push({
      model,
      calls: usage.calls,
      promptTokens: usage.prompt,
      completionTokens: usage.completion,
      costMicros: cost.available ? cost.micros : null,
    });
  }

  const reasons = [
    ...(unknownModels.length === 0
      ? []
      : [`No price is listed for ${unknownModels.join(', ')}.`]),
    ...(unpricedCalls === 0 || unknownModels.length > 0
      ? []
      : [
          `${unpricedCalls} model call(s) reported no usable input/output token counts.`,
        ]),
  ];

  return {
    available: pricedCalls > 0,
    reason:
      byModel.length === 0
        ? 'No model call in the window, so there is no spend to price.'
        : reasons.length > 0
          ? reasons.join(' ')
          : 'Every model call in the window reported usage and is priced.',
    costMicros,
    currency: 'USD',
    tableVersion: PRICING_TABLE_VERSION,
    pricedCalls,
    unpricedCalls,
    unknownModels,
    byModel,
  };
}
