/**
 * One run, as a readable chronological trace.
 *
 * What the stream can honestly support:
 *
 * - Every completed call is one step with its own recorded duration, status
 *   and structure verdict.
 * - Every event has its own timestamp, so the order of recorded events is
 *   known.
 * - A `started` span has **no span id**, so it cannot be paired with its
 *   completion. Pairing by stream position is an inference, not a fact, and
 *   this module says so rather than presenting a fabricated start/end pair.
 *
 * Therefore a step's start time is never computed by subtracting a duration
 * from a timestamp: only the recorded timestamp and the recorded duration are
 * shown, and a `started` span without a completion stays a step of its own,
 * labelled as unmatched.
 */

import type { MetricEvent } from './metrics.js';
import { costOfUsage } from './pricing.js';

export type TraceStepKind =
  'run' | 'model' | 'tool' | 'repair' | 'validator' | 'other';

export interface TraceStep {
  /** Position in the trace, 1-based. */
  readonly index: number;
  readonly kind: TraceStepKind;
  /** The event's own timestamp: the only time that is a fact. */
  readonly timestamp: string | null;
  readonly eventName: string;
  readonly status: string | null;
  readonly level: string | null;
  /** Recorded duration, or null when the event carried none. */
  readonly durationMs: number | null;
  /** The tool or model name, when the event names one. */
  readonly name: string | null;
  /** `valid` | `invalid` | `not_checked`, when the event carries a verdict. */
  readonly argumentStructure: string | null;
  readonly outputStructure: string | null;
  /** The repair round number, for a repair event. */
  readonly repairRound: number | null;
  /** The validator's outcome and codes, for a validator event. */
  readonly ruleCodes: string | null;
  readonly violationCount: number | null;
  /** The limit that ended the run, for a limit stop. */
  readonly limit: string | null;
  /**
   * The model call's usage, on a `model` step that reported it.
   *
   * `null` is "not reported", never zero: a provider that omits usage spent
   * tokens the stream cannot count.
   */
  readonly promptTokens: number | null;
  readonly completionTokens: number | null;
  readonly totalTokens: number | null;
  /**
   * The step's cost in integer micro-USD, priced from the versioned table.
   *
   * `null` when the model is not in the table or the usage is missing: an
   * unpriced call is never shown as free.
   */
  readonly costMicros: number | null;
  /**
   * Set on a `started` span with no matching completion.
   *
   * It is derived from the stream (a start with no later completion of the
   * same name and run), never from an assumed pairing.
   */
  readonly unmatchedStart: boolean;
}

export interface RunTrace {
  readonly runId: string;
  readonly startedAt: string | null;
  readonly terminatedAt: string | null;
  readonly terminalOutcome: string | null;
  readonly durationMs: number | null;
  readonly steps: readonly TraceStep[];
  /**
   * The run's totals, summed over its model steps.
   *
   * Tokens are summed only over calls that reported them, and `costMicros`
   * only over calls that could be priced, so the two are never mixed with an
   * unknown. `unpricedModelCalls` counts what the total leaves out.
   */
  readonly usage: {
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly totalTokens: number;
    readonly costMicros: number;
    readonly pricedModelCalls: number;
    readonly unpricedModelCalls: number;
  };
  /** What this trace cannot show, in plain words. */
  readonly limitations: readonly string[];
}

const KIND_OF = (eventName: string): TraceStepKind => {
  if (eventName.startsWith('run.')) return 'run';
  if (eventName.startsWith('model.')) return 'model';
  if (eventName.startsWith('tool.')) return 'tool';
  if (eventName.startsWith('repair.')) return 'repair';
  if (eventName.startsWith('validator.')) return 'validator';

  return 'other';
};

function stringAttribute(event: MetricEvent, key: string): string | null {
  const value = event.attributes[key];

  return typeof value === 'string' ? value : null;
}

function numberAttribute(event: MetricEvent, key: string): number | null {
  const value = event.attributes[key];

  return typeof value === 'number' && Number.isSafeInteger(value)
    ? value
    : null;
}

/** Adds the values a step actually reported, skipping the unknowns. */
function sum(
  steps: readonly TraceStep[],
  value: (step: TraceStep) => number | null,
): number {
  return steps.reduce((total, step) => total + (value(step) ?? 0), 0);
}

/**
 * Orders events by their timestamp, keeping stream order for equal ones.
 *
 * An event without a timestamp cannot be placed, so it goes last and keeps
 * its relative position: the trace never moves it somewhere it might not
 * belong.
 */
function chronological(events: readonly MetricEvent[]): MetricEvent[] {
  return events
    .map((event, position) => ({ event, position }))
    .sort((left, right) => {
      const a = left.event.timestamp;
      const b = right.event.timestamp;
      const validA = Date.parse(a);
      const validB = Date.parse(b);

      if (Number.isNaN(validA) && Number.isNaN(validB)) {
        return left.position - right.position;
      }

      if (Number.isNaN(validA)) return 1;
      if (Number.isNaN(validB)) return -1;
      if (validA !== validB) return validA - validB;

      return left.position - right.position;
    })
    .map((entry) => entry.event);
}

/** Builds the trace of one run from only that run's events. */
export function buildRunTrace(
  runId: string,
  events: readonly MetricEvent[],
): RunTrace {
  const ordered = chronological(events);

  // A start is matched only by a later completion of the same family in the
  // same run. Without span ids this is the strongest statement that is true.
  const completionOf = (name: string): string | null => {
    if (name === 'tool.call.started') return 'tool.call';
    if (name === 'model.call.started') return 'model.call';
    if (name === 'validator.started') return 'validator.';

    return null;
  };

  const steps: TraceStep[] = ordered.map((event, position) => {
    const family = completionOf(event.eventName);
    const unmatchedStart =
      family !== null &&
      !ordered
        .slice(position + 1)
        .some(
          (later) =>
            later.eventName.startsWith(family) &&
            !later.eventName.endsWith('.started'),
        );

    const model = stringAttribute(event, 'model');
    const promptTokens = numberAttribute(event, 'promptTokens');
    const completionTokens = numberAttribute(event, 'completionTokens');
    // The provider's own total when it sent one; otherwise the sum of the two
    // counts it did send, which is arithmetic on what was reported rather
    // than an invention. Two missing counts stay missing.
    const totalTokens =
      numberAttribute(event, 'totalTokens') ??
      (promptTokens === null && completionTokens === null
        ? null
        : (promptTokens ?? 0) + (completionTokens ?? 0));
    const cost =
      model === null
        ? { available: false as const }
        : costOfUsage(model, { promptTokens, completionTokens });

    return {
      index: position + 1,
      kind: KIND_OF(event.eventName),
      timestamp: Date.parse(event.timestamp) ? event.timestamp : null,
      eventName: event.eventName,
      status: event.status ?? null,
      level: null,
      durationMs: event.durationMs ?? null,
      name: stringAttribute(event, 'tool') ?? model ?? null,
      argumentStructure: stringAttribute(event, 'argumentStructure'),
      outputStructure: stringAttribute(event, 'outputStructure'),
      repairRound: numberAttribute(event, 'repairRound'),
      ruleCodes: stringAttribute(event, 'ruleCodes'),
      violationCount: numberAttribute(event, 'violationCount'),
      limit: stringAttribute(event, 'limit'),
      promptTokens,
      completionTokens,
      totalTokens,
      costMicros: cost.available ? cost.micros : null,
      unmatchedStart,
    };
  });

  // One cost per model step, so a call is never counted twice: the totals are
  // the sum of the steps shown, not a second reading of the same events.
  const modelSteps = steps.filter(
    (step) =>
      step.kind === 'model' && step.eventName === 'model.call.succeeded',
  );
  // The cost is priced once from the run's summed tokens, never by adding the
  // per-call rounded costs: rounding each call to a whole micro-USD and then
  // summing drifts from the price of the sum, and the CLI and the dashboard
  // must report the same figure for the same run.
  const promptTotal = sum(modelSteps, (step) => step.promptTokens);
  const completionTotal = sum(modelSteps, (step) => step.completionTokens);
  const models = new Set(
    modelSteps.map((step) => step.name).filter((name) => name !== null),
  );
  const runCost =
    models.size === 1
      ? costOfUsage([...models][0]!, {
          promptTokens: promptTotal,
          completionTokens: completionTotal,
        })
      : null;
  const usage = {
    promptTokens: promptTotal,
    completionTokens: completionTotal,
    totalTokens: sum(modelSteps, (step) => step.totalTokens),
    // Several models in one run have no single price, so the per-call costs
    // are the only honest total then; each step still shows its own.
    costMicros:
      runCost !== null && runCost.available
        ? runCost.micros
        : sum(modelSteps, (step) => step.costMicros),
    pricedModelCalls: modelSteps.filter((step) => step.costMicros !== null)
      .length,
    unpricedModelCalls: modelSteps.filter((step) => step.costMicros === null)
      .length,
  };

  const start = ordered.find((event) => event.eventName === 'run.started');
  const terminals = ordered.filter((event) =>
    [
      'run.completed',
      'run.incomplete',
      'run.failed',
      'run.timed_out',
      'run.stopped_by_limit',
    ].includes(event.eventName),
  );
  const terminal = terminals[0];
  const distinct = [...new Set(terminals.map((event) => event.eventName))];
  const duration =
    distinct.length === 1 && terminal?.durationMs !== undefined
      ? terminal.durationMs
      : null;

  const limitations: string[] = [
    'Events carry no span id, so a started span cannot be paired with its completion by identity. Steps are ordered by their recorded timestamp only.',
    'A step shows the event timestamp and the recorded duration; the start time is never computed by subtracting the duration from it.',
  ];

  if (start === undefined) {
    limitations.push(
      'No run.started event: this run has no recorded start time, and nothing here reconstructs one.',
    );
  }

  if (terminals.length === 0) {
    limitations.push(
      'No terminal event: the run has no recorded outcome, so its duration is unknown.',
    );
  }

  if (distinct.length > 1) {
    limitations.push(
      `Contradictory terminal events (${distinct.join(', ')}): the outcome is ambiguous and no duration is reported.`,
    );
  }

  if (steps.some((step) => step.unmatchedStart)) {
    limitations.push(
      'At least one started span has no later completion of its family: it is marked unmatched rather than assumed to have succeeded.',
    );
  }

  if (usage.unpricedModelCalls > 0) {
    limitations.push(
      `${usage.unpricedModelCalls} model call(s) could not be priced (unknown model or missing usage): their tokens are not in the cost total, and the cost is a lower bound rather than the run's full spend.`,
    );
  }

  return {
    runId,
    startedAt: start?.timestamp ?? null,
    terminatedAt: terminal?.timestamp ?? null,
    terminalOutcome: distinct.length === 1 ? (distinct[0] ?? null) : null,
    durationMs: duration,
    usage,
    steps,
    limitations,
  };
}
