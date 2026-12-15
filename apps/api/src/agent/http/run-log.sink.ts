import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

import type { RunLogEntry } from '../loop/run-log.js';
import { runLogLine } from '../loop/run-log.js';

/**
 * A file-backed run log sink (JSONL, one entry per run).
 *
 * It runs only in the backend, never in a browser, and writes nothing but what
 * `runLogLine` produces: ids, an outcome, tool names and a duration. The path
 * comes from configuration, so it is server-side storage, not a public file.
 *
 * A write failure is swallowed: the run's answer must not depend on the log.
 */
export function createFileRunLogSink(
  path: string,
): (entry: RunLogEntry) => void {
  return (entry) => {
    // Opt-in: on a host with a read-only file system (e.g. Vercel) the platform
    // log is the run log. The line holds the same fields as the file.
    if (process.env.AGENT_RUN_LOG_STDOUT === '1') {
      process.stdout.write(runLogLine(entry));
    }

    try {
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, runLogLine(entry), 'utf8');
    } catch {
      // Evidence only: never fail a run because the log could not be written.
    }
  };
}
