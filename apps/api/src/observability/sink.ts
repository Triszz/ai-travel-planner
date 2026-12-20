import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

import { telemetryLine, type TelemetryEvent } from './event.js';

/**
 * Where telemetry goes.
 *
 * The write is **synchronous**, deliberately. The stream is small, bounded
 * and local (one line per span, at most a few dozen per run), so a synchronous
 * append costs microseconds and buys three properties an async queue would
 * not have for free:
 *
 * - no unbounded in-memory buffer when the disk is slow;
 * - no ordering problem between a span and the run's terminal event;
 * - no unhandled rejection, because there is no promise.
 *
 * A sink must never throw: telemetry is evidence, never a reason for a run to
 * fail or to slow down indefinitely.
 */
export type TelemetrySink = (event: TelemetryEvent) => void;

/** A sink that writes nothing. The default when telemetry is not configured. */
export const noopTelemetrySink: TelemetrySink = () => undefined;

export interface FileTelemetrySinkOptions {
  /** Also write each line to stdout, for a host with a read-only file system. */
  readonly stdout?: boolean;
}

/**
 * A file-backed sink: JSONL, one event per line, appended.
 *
 * A write failure is swallowed: it must not turn a completed plan into a
 * failure, and must not create one. The failure is not silent in the sense
 * that matters: the run's own outcome is unaffected and the missing lines are
 * visible as a gap in the stream. Nothing is retried and nothing is buffered,
 * so a broken disk cannot grow memory or block the run.
 */
export function createFileTelemetrySink(
  path: string,
  options: FileTelemetrySinkOptions = {},
): TelemetrySink {
  return (event) => {
    try {
      const line = telemetryLine(event);

      if (options.stdout === true) {
        process.stdout.write(line);
      }

      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, line, 'utf8');
    } catch {
      // Evidence only: never fail a run because the log could not be written.
    }
  };
}

/**
 * A sink that keeps events in an array. For tests and diagnostics.
 */
export function createMemoryTelemetrySink(): {
  readonly sink: TelemetrySink;
  readonly events: TelemetryEvent[];
} {
  const events: TelemetryEvent[] = [];

  return {
    sink: (event) => {
      events.push(event);
    },
    events,
  };
}

/** Where durable telemetry rows are written. */
export interface TelemetryAppendTarget {
  append(event: TelemetryEvent): Promise<void>;
}

/**
 * A durable sink: one row per event, in PostgreSQL.
 *
 * The deployed API's filesystem is ephemeral, so a file sink there would lose
 * its evidence on the next restart. The row stores the exact event object, so
 * the reader parses it with the same parser as a JSONL line.
 *
 * Same contract as the file sink: it never throws, never blocks the run and
 * never buffers without limit. Writes are queued in order and the queue is
 * bounded: past the cap an event is dropped (a gap in the stream) rather than
 * growing memory or delaying the plan. A write failure is swallowed for the
 * same reason: telemetry is evidence, not a precondition of a run.
 */
export function createDurableTelemetrySink(
  target: TelemetryAppendTarget,
  options: { readonly maxPending?: number } = {},
): TelemetrySink & { readonly flush: () => Promise<void> } {
  const maxPending = options.maxPending ?? 1000;
  let pending = 0;
  let chain: Promise<void> = Promise.resolve();

  const sink: TelemetrySink = (event) => {
    if (pending >= maxPending) {
      return;
    }

    pending += 1;
    chain = chain
      .then(() => target.append(event))
      .catch(() => undefined)
      .finally(() => {
        pending -= 1;
      });
  };

  // Settles when every queued write has been attempted. Not used by the run
  // path (which never waits), but by tests and by a graceful shutdown.
  return Object.assign(sink, {
    flush: (): Promise<void> => chain,
  });
}
