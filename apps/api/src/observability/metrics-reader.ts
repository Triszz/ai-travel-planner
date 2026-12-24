/**
 * Reading the telemetry JSONL stream back.
 *
 * This is the ingestion boundary, kept separate from the pure aggregation in
 * `metrics.ts`: here a line is parsed and shape-checked, there the events are
 * counted.
 *
 * A malformed line never stops the read. It is reported by its line number
 * and a short reason, and the raw payload is never echoed: a broken line can
 * contain anything, including what the redaction boundary was there to keep
 * out.
 */

import type { MetricEvent } from './metrics.js';

/** One line that could not be read, and why. No payload, ever. */
export interface ParseError {
  /** 1-based line number. */
  readonly line: number;
  readonly reason: ParseErrorReason;
}

export type ParseErrorReason =
  'EMPTY_LINE' | 'NOT_JSON' | 'NOT_AN_OBJECT' | 'INVALID_EVENT_SHAPE';

export interface ParsedTelemetry {
  readonly events: readonly MetricEvent[];
  readonly errors: readonly ParseError[];
  /** Lines read, including the ones that failed. */
  readonly lineCount: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A primitive attribute map, as the redaction boundary writes it. */
function attributesOf(value: unknown): MetricEvent['attributes'] {
  if (!isRecord(value)) {
    return {};
  }

  const attributes: Record<string, string | number | boolean | null> = {};

  for (const [key, entry] of Object.entries(value)) {
    if (
      typeof entry === 'string' ||
      typeof entry === 'number' ||
      typeof entry === 'boolean' ||
      entry === null
    ) {
      attributes[key] = entry;
    }
  }

  return attributes;
}

/**
 * Turns one parsed line into an event, or says why it is not one.
 *
 * Only the shape this module relies on is checked. A missing run id or a bad
 * timestamp is a data-quality matter for the aggregator, not a parse error:
 * the event is kept so it can be counted.
 */
function toEvent(value: Record<string, unknown>): MetricEvent | null {
  if (typeof value.eventName !== 'string') {
    return null;
  }

  return {
    timestamp: typeof value.timestamp === 'string' ? value.timestamp : '',
    eventName: value.eventName,
    ...(typeof value.runId === 'string' ? { runId: value.runId } : {}),
    ...(typeof value.durationMs === 'number'
      ? { durationMs: value.durationMs }
      : {}),
    ...(typeof value.status === 'string' ? { status: value.status } : {}),
    attributes: attributesOf(value.attributes),
  };
}

/** Parses a whole JSONL document, keeping every good line and reporting the rest. */
export function parseTelemetryJsonl(content: string): ParsedTelemetry {
  const events: MetricEvent[] = [];
  const errors: ParseError[] = [];
  const lines = content.split(/\r?\n/u);
  let lineCount = 0;

  for (const [index, line] of lines.entries()) {
    const lineNumber = index + 1;

    // A trailing newline produces one empty last element: it is not a line.
    if (line.trim() === '' && lineNumber === lines.length) {
      continue;
    }

    lineCount += 1;

    if (line.trim() === '') {
      errors.push({ line: lineNumber, reason: 'EMPTY_LINE' });

      continue;
    }

    let parsed: unknown;

    try {
      parsed = JSON.parse(line);
    } catch {
      errors.push({ line: lineNumber, reason: 'NOT_JSON' });

      continue;
    }

    if (!isRecord(parsed)) {
      errors.push({ line: lineNumber, reason: 'NOT_AN_OBJECT' });

      continue;
    }

    const event = toEvent(parsed);

    if (event === null) {
      errors.push({ line: lineNumber, reason: 'INVALID_EVENT_SHAPE' });

      continue;
    }

    events.push(event);
  }

  return { events, errors, lineCount };
}
