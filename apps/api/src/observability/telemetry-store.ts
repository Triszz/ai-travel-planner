/**
 * Reading the telemetry stream from where the sink wrote it.
 *
 * The file is the source of truth: it is appended one line per event and it
 * survives a restart of the process that wrote it (as long as the directory
 * does). This module only reads: it never writes, rotates or repairs.
 *
 * A read is bounded on purpose. Telemetry grows without limit, so a whole file
 * is never loaded blindly: the read refuses a file larger than the cap and
 * keeps only the newest lines when the line cap is reached, because a dashboard
 * is interested in the recent past, not in the first day of the log.
 */

import { readFileSync, statSync } from 'node:fs';

import type { MetricEvent } from './metrics.js';
import { parseTelemetryJsonl, type ParseError } from './metrics-reader.js';

/** How much of the stream one read may take. */
export const TELEMETRY_READ_LIMITS = {
  /** A file larger than this is refused, not silently truncated. */
  maxBytes: 32 * 1024 * 1024,
  /** Only the newest lines are kept when the file has more. */
  maxLines: 100_000,
} as const;

export type TelemetryReadErrorCode =
  'NOT_CONFIGURED' | 'NOT_FOUND' | 'TOO_LARGE' | 'UNREADABLE';

/** Why the stream could not be read. Never carries file content. */
export interface TelemetryReadError {
  readonly code: TelemetryReadErrorCode;
  readonly message: string;
}

export interface TelemetryRead {
  /** Newest events, oldest first. */
  readonly events: readonly MetricEvent[];
  readonly parseErrors: readonly ParseError[];
  /** Lines kept, after the line cap. */
  readonly linesKept: number;
  /** The file's modification time, ISO UTC, or null when unreadable. */
  readonly modifiedAt: string | null;
  /** Set when the stream could not be read at all. */
  readonly error: TelemetryReadError | null;
}

/**
 * Where telemetry is read from, as the dashboard sees it.
 *
 * It is an interface so the HTTP layer can be tested without a file system or
 * a database, and so the path stays a configuration concern of the module that
 * wires it.
 *
 * `read` is asynchronous because the deployed store is PostgreSQL: the file
 * implementation simply resolves immediately, so one read model serves both.
 */
export interface TelemetryStore {
  read(): Promise<TelemetryRead>;
}

function unreadable(error: TelemetryReadError): TelemetryRead {
  return {
    events: [],
    parseErrors: [],
    linesKept: 0,
    modifiedAt: null,
    error,
  };
}

/**
 * A store over one JSONL file.
 *
 * An absent file is not an error of the application: telemetry is opt-in by
 * path, so a fresh deployment has no stream yet. It is reported as
 * `NOT_FOUND`, and every metric built from it is empty rather than zero.
 */
export function createFileTelemetryStore(
  path: string | undefined,
): TelemetryStore {
  return {
    async read() {
      if (path === undefined || path.trim() === '') {
        return unreadable({
          code: 'NOT_CONFIGURED',
          message: 'No telemetry path is configured.',
        });
      }

      let size: number;
      let modifiedAt: string;

      try {
        const stats = statSync(path);

        size = stats.size;
        modifiedAt = stats.mtime.toISOString();
      } catch {
        return unreadable({
          code: 'NOT_FOUND',
          message: 'No telemetry file exists at the configured path yet.',
        });
      }

      if (size > TELEMETRY_READ_LIMITS.maxBytes) {
        return unreadable({
          code: 'TOO_LARGE',
          message: 'The telemetry file exceeds the read limit.',
        });
      }

      let content: string;

      try {
        content = readFileSync(path, 'utf8');
      } catch {
        return unreadable({
          code: 'UNREADABLE',
          message: 'The telemetry file could not be read.',
        });
      }

      const lines = content.split('\n');

      // A trailing newline is not a line.
      if (lines.length > 0 && lines[lines.length - 1] === '') {
        lines.pop();
      }

      const kept = lines.slice(-TELEMETRY_READ_LIMITS.maxLines);
      // Line numbers stay relative to what was read, so they are truthful for
      // the window the dashboard shows and not for the whole file.
      const parsed = parseTelemetryJsonl(kept.join('\n'));

      return {
        events: parsed.events,
        parseErrors: parsed.errors,
        linesKept: kept.length,
        modifiedAt,
        error: null,
      };
    },
  };
}

/** A store that returns nothing, for a deployment without telemetry. */
export function createEmptyTelemetryStore(
  error: TelemetryReadError = {
    code: 'NOT_CONFIGURED',
    message: 'No telemetry path is configured.',
  },
): TelemetryStore {
  return { read: async () => unreadable(error) };
}
