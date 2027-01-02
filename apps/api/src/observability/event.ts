/**
 * The telemetry event contract.
 *
 * One event is one structured JSON object: never a concatenated message. It
 * is built from a closed catalog, so an event that is not named here cannot be
 * written, and an attribute that its event does not declare cannot be written
 * either (see `redaction.ts` for the boundary itself).
 *
 * Correlation: `runId` is the identity the run already has
 * (`randomUUID()` in the planning-run service, reused as `requestId`), so
 * every span of one run carries the same id instead of a new one per span.
 */

import {
  sanitizeAttributes,
  type AttributeSpec,
  type SafeAttributes,
} from './redaction.js';

/** Where telemetry comes from. One value today. */
export const TELEMETRY_SERVICE = 'api';

/**
 * The planning mode a request was made in.
 *
 * It is the mode of the *request*, not of the event: the same lifecycle event
 * is emitted for both modes, and the mode is always stated by the caller that
 * knows it (see `request.opened` and `plan.saved`). A span of an agent run is
 * `agent`, because only the agent loop emits it.
 */
export const TELEMETRY_MODES = ['agent', 'manual'] as const;

export type TelemetryMode = (typeof TELEMETRY_MODES)[number];

/** Whether a value is a mode the stream can carry. */
export function isTelemetryMode(value: unknown): value is TelemetryMode {
  return (
    typeof value === 'string' &&
    (TELEMETRY_MODES as readonly string[]).includes(value)
  );
}

export type TelemetryLevel = 'debug' | 'info' | 'warn' | 'error';

export type TelemetryStatus =
  'started' | 'success' | 'error' | 'rejected' | 'timeout';

/**
 * One event, ready to be serialised.
 *
 * Optional fields are **absent**, never `null`, when they do not apply: a
 * missing plan id must not look like a plan id of `null`.
 */
export interface TelemetryEvent {
  /** ISO 8601, UTC, millisecond precision, always ending in `Z`. */
  readonly timestamp: string;
  readonly level: TelemetryLevel;
  readonly service: typeof TELEMETRY_SERVICE;
  readonly eventName: TelemetryEventName;
  readonly mode: TelemetryMode;
  readonly runId?: string;
  readonly requestId?: string;
  readonly planId?: string;
  /** Whole milliseconds, measured on a monotonic clock, never negative. */
  readonly durationMs?: number;
  readonly status?: TelemetryStatus;
  readonly errorCode?: string;
  /** Allowlisted, primitive-only diagnostic fields. */
  readonly attributes: SafeAttributes;
}

/** The seven tool names, repeated here so the spec is closed without a cycle. */
const TOOL_NAMES = [
  'get_profile',
  'search_places',
  'get_menu',
  'get_travel_time',
  'get_weather',
  'compute_cost',
  'validate_plan',
  'UNKNOWN_TOOL',
] as const;

/** Every rule code the draft validator can report, plus its own failure. */
const RULE_CODES = [
  'PLACE_NOT_FOUND',
  'PLACE_NOT_CANDIDATE',
  'ITEM_NOT_FOUND',
  'NO_ITEM',
  'OUTSIDE_REQUEST',
  'CLOSED',
  'TRAVEL_TIME',
  'RAIN',
  'OVER_AMOUNT',
  'OVER_CAP',
  'OVER_TOTAL',
  'EMPTY_DAY',
  'SCHEMA',
  'NO_DATA',
  'VALIDATOR',
] as const;

/** How a structure verdict is recorded. `not_checked` is never `valid`. */
const STRUCTURE = ['valid', 'invalid', 'not_checked'] as const;

const LIMITS = [
  'REPAIR_ROUNDS',
  'TOOL_CALLS',
  'TIMEOUT',
  'SPEND_CAP',
  'LEDGER_REJECTED',
  'WORKER_FENCED',
] as const;

interface EventSpec {
  readonly level: TelemetryLevel;
  readonly status: TelemetryStatus;
  /**
   * Where the event's `mode` comes from.
   *
   * Absent means the event is emitted only by the agent loop, so its mode is
   * `agent` by construction: no manual request ever produces a run span.
   * `request` means the event is lifecycle-scoped and the emitting caller must
   * state the mode; the event is dropped when it does not, because a lifecycle
   * event with a guessed mode would corrupt the Agent-vs-Manual comparison.
   */
  readonly mode?: 'request';
  readonly attributes: AttributeSpec;
}

const NO_ATTRIBUTES: AttributeSpec = {};

const MODEL_ATTRIBUTES: AttributeSpec = { model: { kind: 'identifier' } };

const TOOL_ATTRIBUTES: AttributeSpec = {
  tool: { kind: 'enum', values: TOOL_NAMES },
  argumentStructure: { kind: 'enum', values: STRUCTURE },
  outputStructure: { kind: 'enum', values: STRUCTURE },
};

/**
 * The closed catalog of events.
 *
 * A field name that is not listed for an event cannot be written for it.
 */
export const TELEMETRY_EVENTS = {
  // --- Request lifecycle: one measured request, both modes. --------------
  //
  // These two events are the measurement of PA#5 criterion 4. They are the
  // only events whose mode is stated by the caller, and the only ones that
  // span a whole user request instead of one agent span.
  'request.opened': {
    level: 'info',
    status: 'started',
    mode: 'request',
    attributes: NO_ATTRIBUTES,
  },
  'plan.saved': {
    level: 'info',
    status: 'success',
    mode: 'request',
    attributes: NO_ATTRIBUTES,
  },

  // --- Run lifecycle: exactly one terminal event per run. ----------------
  'run.started': {
    level: 'info',
    status: 'started',
    attributes: NO_ATTRIBUTES,
  },
  'run.completed': {
    level: 'info',
    status: 'success',
    attributes: NO_ATTRIBUTES,
  },
  'run.incomplete': {
    level: 'warn',
    status: 'rejected',
    attributes: NO_ATTRIBUTES,
  },
  'run.failed': { level: 'error', status: 'error', attributes: NO_ATTRIBUTES },
  'run.timed_out': {
    level: 'warn',
    status: 'timeout',
    attributes: NO_ATTRIBUTES,
  },
  'run.stopped_by_limit': {
    level: 'warn',
    status: 'rejected',
    attributes: { limit: { kind: 'enum', values: LIMITS } },
  },

  // --- Model calls ------------------------------------------------------
  'model.call.started': {
    level: 'debug',
    status: 'started',
    attributes: MODEL_ATTRIBUTES,
  },
  'model.call.succeeded': {
    level: 'debug',
    status: 'success',
    attributes: {
      ...MODEL_ATTRIBUTES,
      promptTokens: { kind: 'integer' },
      completionTokens: { kind: 'integer' },
      totalTokens: { kind: 'integer' },
    },
  },
  'model.call.failed': {
    level: 'error',
    status: 'error',
    attributes: MODEL_ATTRIBUTES,
  },
  'model.call.timed_out': {
    level: 'warn',
    status: 'timeout',
    attributes: MODEL_ATTRIBUTES,
  },

  // --- Tool calls -------------------------------------------------------
  'tool.call.started': {
    level: 'debug',
    status: 'started',
    attributes: TOOL_ATTRIBUTES,
  },
  'tool.call.succeeded': {
    level: 'debug',
    status: 'success',
    attributes: TOOL_ATTRIBUTES,
  },
  'tool.call.failed': {
    level: 'warn',
    status: 'error',
    attributes: TOOL_ATTRIBUTES,
  },
  'tool.call.timed_out': {
    level: 'warn',
    status: 'timeout',
    attributes: TOOL_ATTRIBUTES,
  },

  // --- Repair rounds ----------------------------------------------------
  'repair.round.started': {
    level: 'info',
    status: 'started',
    attributes: { repairRound: { kind: 'integer' } },
  },
  'repair.round.succeeded': {
    level: 'info',
    status: 'success',
    attributes: { repairRound: { kind: 'integer' } },
  },
  'repair.round.failed': {
    level: 'warn',
    status: 'error',
    attributes: {
      repairRound: { kind: 'integer' },
      ruleCodes: { kind: 'codes', values: RULE_CODES },
      violationCount: { kind: 'integer' },
    },
  },
  'repair.exhausted': {
    level: 'warn',
    status: 'rejected',
    attributes: {
      repairRound: { kind: 'integer' },
      ruleCodes: { kind: 'codes', values: RULE_CODES },
      violationCount: { kind: 'integer' },
    },
  },

  // --- Final backend validator ------------------------------------------
  'validator.started': {
    level: 'debug',
    status: 'started',
    attributes: NO_ATTRIBUTES,
  },
  'validator.passed': {
    level: 'info',
    status: 'success',
    attributes: { violationCount: { kind: 'integer' } },
  },
  'validator.rejected': {
    level: 'warn',
    status: 'rejected',
    attributes: {
      ruleCodes: { kind: 'codes', values: RULE_CODES },
      violationCount: { kind: 'integer' },
    },
  },
} as const satisfies Record<string, EventSpec>;

export type TelemetryEventName = keyof typeof TELEMETRY_EVENTS;

/** The event names, for a closed value in a test or a consumer. */
export const TELEMETRY_EVENT_NAMES = Object.keys(
  TELEMETRY_EVENTS,
) as TelemetryEventName[];

/** What a caller may supply: the safe identity fields, never arbitrary data. */
export interface TelemetryContext {
  /**
   * The mode of the request, for a lifecycle event only.
   *
   * It is ignored for an agent span (whose mode is `agent` by construction)
   * and required for `request.opened` / `plan.saved`.
   */
  readonly mode?: TelemetryMode;
  readonly runId?: string;
  readonly requestId?: string;
  readonly planId?: string;
  readonly durationMs?: number;
  readonly errorCode?: string;
  readonly attributes?: Readonly<Record<string, unknown>>;
}

/**
 * UTC ISO 8601 with milliseconds, from an epoch time.
 *
 * Always UTC: a local timestamp in a log is ambiguous during the seven-hour
 * window between Ho Chi Minh City and UTC.
 */
export function isoTimestamp(epochMs: number): string {
  return new Date(epochMs).toISOString();
}

/**
 * Builds one event, or returns null when the catalog rejects it.
 *
 * It never throws: a malformed event is dropped rather than written, because
 * telemetry is evidence, never a reason for a run to fail.
 *
 * A lifecycle event (`mode: 'request'`) is rejected without a valid `mode` and
 * a `requestId`: an event that cannot be attributed or correlated cannot be
 * measured, and dropping it is honest, while writing it with a default would
 * not be.
 */
export function buildTelemetryEvent(
  eventName: TelemetryEventName,
  context: TelemetryContext,
  timestamp: string,
): TelemetryEvent | null {
  const spec: EventSpec = TELEMETRY_EVENTS[eventName];

  let mode: TelemetryMode = 'agent';

  if (spec.mode === 'request') {
    if (!isTelemetryMode(context.mode) || context.requestId === undefined) {
      return null;
    }

    mode = context.mode;
  }

  const base: {
    -readonly [K in keyof TelemetryEvent]?: TelemetryEvent[K];
  } = {
    timestamp,
    level: spec.level,
    service: TELEMETRY_SERVICE,
    eventName,
    mode,
    status: spec.status,
    attributes: sanitizeAttributes(spec.attributes, context.attributes),
  };

  // Identity fields are copied only when present and safe. The allowlist for
  // them is the same identifier check the attributes use.
  const identity = sanitizeAttributes(
    {
      runId: { kind: 'identifier' },
      requestId: { kind: 'identifier' },
      planId: { kind: 'identifier' },
      errorCode: { kind: 'identifier' },
    },
    { ...context },
  );

  for (const [key, value] of Object.entries(identity)) {
    (base as Record<string, unknown>)[key] = value;
  }

  if (
    context.durationMs !== undefined &&
    Number.isSafeInteger(context.durationMs) &&
    context.durationMs >= 0
  ) {
    base.durationMs = context.durationMs;
  }

  return Object.freeze(base) as TelemetryEvent;
}

/** One event as one JSONL line, with exactly one trailing newline. */
export function telemetryLine(event: TelemetryEvent): string {
  return `${JSON.stringify(event)}\n`;
}
