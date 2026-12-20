/**
 * The `alert:evaluate` command's pure parts: its arguments, its exit code and
 * its output line.
 *
 * The evaluation itself lives in `evaluator.ts`, which is what both the CLI and
 * the API call; nothing is implemented twice here.
 */

import type { EvaluationRecord } from './evaluator.js';

/** Parses `--rehearsal`. Any other argument is an error, never ignored. */
export function parseAlertCliArguments(
  argv: readonly string[],
): { readonly rehearsal: boolean } | { readonly error: string } {
  let rehearsal = false;

  for (const argument of argv) {
    if (argument === '--rehearsal') {
      rehearsal = true;
    } else {
      return { error: `Unknown argument: ${argument}` };
    }
  }

  return { rehearsal };
}

/**
 * The exit code of one recorded outcome, for the scheduler.
 *
 * `0` recorded (including no change and insufficient data, which are not
 * failures), `1` it could not record, `3` it did nothing because another
 * evaluation held the lease. A lock skip is not an error: the other run is
 * doing the work.
 */
export function exitCodeOf(record: EvaluationRecord): number {
  if (record.outcome === 'skipped_locked') {
    return 3;
  }

  return record.outcome === 'failed' ? 1 : 0;
}

/** A one-line, safe summary. No path, no credential, no event payload. */
export function describeRecord(record: EvaluationRecord): string {
  return [
    `evaluation ${record.evaluatedAt}`,
    `source=${record.source}`,
    `outcome=${record.outcome}`,
    `slo=${record.sloState}`,
    `achieved=${record.measuredPercent === null ? 'n/a' : `${record.measuredPercent}%`}`,
    `eligible=${record.eligible}`,
    `good=${record.good}`,
    `transition=${record.transition}`,
    ...(record.alertId === null ? [] : [`alert=${record.alertId}`]),
    `durationMs=${record.durationMs}`,
    ...(record.detail === null ? [] : [`detail=${record.detail}`]),
  ].join(' ');
}
