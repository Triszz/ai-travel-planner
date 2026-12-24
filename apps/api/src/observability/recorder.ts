import {
  buildTelemetryEvent,
  isoTimestamp,
  type TelemetryContext,
  type TelemetryEvent,
  type TelemetryEventName,
} from './event.js';
import type { TelemetrySink } from './sink.js';

/**
 * The one way the backend writes telemetry.
 *
 * Two clocks, deliberately:
 *
 * - `now` is the wall clock, used only for the event's `timestamp`;
 * - `monotonic` is a monotonic clock, used only for durations.
 *
 * A duration measured on the wall clock can be negative or wrong after an NTP
 * step; a monotonic one cannot. `now` is the loop's existing injected clock,
 * and `monotonic` defaults to `performance.now()`.
 *
 * `emit` never throws: an event that the catalog rejects is dropped, and a
 * sink that throws is contained. Telemetry is evidence, never a reason for a
 * run to fail.
 */
export interface TelemetryRecorder {
  /** Records one event. Missing or unsafe fields are omitted, never invented. */
  emit(eventName: TelemetryEventName, context?: TelemetryContext): void;
  /** A monotonic mark, to be passed to {@link since}. */
  mark(): number;
  /** Whole milliseconds since a mark, never negative. */
  since(mark: number): number;
}

export interface TelemetryRecorderOptions {
  readonly sink: TelemetrySink;
  /** The wall clock. */
  readonly now?: () => number;
  /** The monotonic clock used for durations. */
  readonly monotonic?: () => number;
}

export function createTelemetryRecorder(
  options: TelemetryRecorderOptions,
): TelemetryRecorder {
  const now = options.now ?? (() => Date.now());
  const monotonic = options.monotonic ?? (() => performance.now());

  return {
    emit(eventName, context = {}) {
      try {
        const durationMs =
          context.durationMs === undefined
            ? undefined
            : Math.max(0, Math.round(context.durationMs));

        const event: TelemetryEvent | null = buildTelemetryEvent(
          eventName,
          durationMs === undefined ? context : { ...context, durationMs },
          isoTimestamp(now()),
        );

        if (event === null) {
          return;
        }

        options.sink(event);
      } catch {
        // A rejected event or a failing sink never fails the run.
      }
    },
    mark: () => monotonic(),
    since: (mark) => Math.max(0, Math.round(monotonic() - mark)),
  };
}
