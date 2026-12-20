/**
 * The alert that watches the SLO, and its history.
 *
 * One rule: the SLO is breached. A breach opens one alert and keeps it open;
 * further evaluations of the same continuous breach update it (last evaluated,
 * worst measured value) but never append a second entry. When the SLO is
 * healthy again the alert is resolved, once. `INSUFFICIENT_DATA` neither opens
 * nor resolves an alert: not knowing is not health.
 *
 * The history is an append-only JSONL file, written by one function that
 * returns a result instead of throwing: an alert that cannot be written must
 * not take the process (or the run that triggered it) down with it.
 */

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

import type { SloEvaluation, SloState } from './slo.js';

export const ALERT_RULE = {
  id: 'ALERT-SLO-PLAN-LATENCY',
  severity: 'warning',
  /** The state that opens an alert. */
  firingState: 'BREACHED' satisfies SloState,
} as const;

export type AlertStatus = 'firing' | 'resolved';

/** One entry of the history. It holds numbers and ids, never telemetry. */
export interface AlertRecord {
  /** Stable for one continuous breach: `ruleId` + the opening timestamp. */
  readonly alertId: string;
  readonly ruleId: string;
  readonly severity: string;
  readonly status: AlertStatus;
  /** ISO UTC. For `firing`, when the breach was first seen. */
  readonly timestamp: string;
  readonly sloId: string;
  readonly measuredPercent: number | null;
  readonly thresholdPercent: number;
  readonly eligible: number;
  readonly good: number;
  readonly windowStart: string;
  readonly windowEnd: string;
  /** `rehearsal` only when a controlled rehearsal produced it. */
  readonly source: 'production' | 'rehearsal';
  /** Whether this entry opened the alert or updated/closed it. */
  readonly transition: 'opened' | 'updated' | 'resolved';
  /** The worst percentage seen during the breach, for the record. */
  readonly worstPercent: number | null;
  readonly evaluations: number;
}

export interface AlertState {
  /** The open alert, or null. */
  readonly open: AlertRecord | null;
  readonly lastEvaluatedAt: string | null;
  readonly lastState: SloState | null;
}

export interface AlertEvaluation {
  readonly state: AlertState;
  /** The entry to persist, if this evaluation changed anything. */
  readonly record: AlertRecord | null;
  readonly transition: 'opened' | 'updated' | 'resolved' | 'none';
}

/**
 * Folds one SLO evaluation into the alert state.
 *
 * Pure: the state in, the state and the record to append out. The caller
 * decides where it is stored.
 */
export function evaluateAlert(
  previous: AlertState,
  slo: SloEvaluation,
  options: { readonly source: 'production' | 'rehearsal' } = {
    source: 'production',
  },
): AlertEvaluation {
  const now = slo.windowEnd;

  if (slo.state === 'INSUFFICIENT_DATA') {
    // Neither a breach nor a recovery: the open alert is untouched.
    return {
      state: {
        ...previous,
        lastEvaluatedAt: now,
        lastState: slo.state,
      },
      record: null,
      transition: 'none',
    };
  }

  if (slo.state === 'HEALTHY') {
    if (previous.open === null) {
      return {
        state: { open: null, lastEvaluatedAt: now, lastState: slo.state },
        record: null,
        transition: 'none',
      };
    }

    const resolved: AlertRecord = {
      ...previous.open,
      status: 'resolved',
      timestamp: now,
      transition: 'resolved',
      measuredPercent: slo.achievedPercent,
      eligible: slo.eligible,
      good: slo.good,
      windowStart: slo.windowStart,
      windowEnd: slo.windowEnd,
    };

    return {
      state: { open: null, lastEvaluatedAt: now, lastState: slo.state },
      record: resolved,
      transition: 'resolved',
    };
  }

  // BREACHED
  if (previous.open !== null) {
    const worst =
      previous.open.worstPercent === null || slo.achievedPercent === null
        ? (previous.open.worstPercent ?? slo.achievedPercent)
        : Math.min(previous.open.worstPercent, slo.achievedPercent);

    const updated: AlertRecord = {
      ...previous.open,
      timestamp: previous.open.timestamp,
      transition: 'updated',
      measuredPercent: slo.achievedPercent,
      eligible: slo.eligible,
      good: slo.good,
      windowStart: slo.windowStart,
      windowEnd: slo.windowEnd,
      worstPercent: worst,
      evaluations: previous.open.evaluations + 1,
    };

    return {
      state: {
        open: updated,
        lastEvaluatedAt: now,
        lastState: slo.state,
      },
      record: updated,
      transition: 'updated',
    };
  }

  const opened: AlertRecord = {
    // Stable for this breach: the opening instant is part of the id.
    alertId: `${ALERT_RULE.id}:${now}`,
    ruleId: ALERT_RULE.id,
    severity: ALERT_RULE.severity,
    status: 'firing',
    timestamp: now,
    sloId: slo.sloId,
    measuredPercent: slo.achievedPercent,
    thresholdPercent: slo.targetPercent,
    eligible: slo.eligible,
    good: slo.good,
    windowStart: slo.windowStart,
    windowEnd: slo.windowEnd,
    source: options.source,
    transition: 'opened',
    worstPercent: slo.achievedPercent,
    evaluations: 1,
  };

  return {
    state: { open: opened, lastEvaluatedAt: now, lastState: slo.state },
    record: opened,
    transition: 'opened',
  };
}

/** The state as it is rebuilt from the history, oldest entry first. */
export function replayHistory(entries: readonly AlertRecord[]): AlertState {
  let open: AlertRecord | null = null;
  let lastEvaluatedAt: string | null = null;
  let lastState: SloState | null = null;

  for (const entry of entries) {
    lastEvaluatedAt = entry.timestamp;

    if (entry.status === 'firing') {
      // The same continuous breach: one entry, updated, never duplicated.
      open = { ...entry, evaluations: entry.evaluations };
      lastState = 'BREACHED';
    } else {
      open = null;
      lastState = 'HEALTHY';
    }
  }

  return { open, lastEvaluatedAt, lastState };
}

export type AlertWriteResult =
  | { readonly ok: true; readonly duplicate?: boolean }
  | { readonly ok: false; readonly reason: string };

/**
 * Where the alert history lives.
 *
 * Asynchronous, because the deployed store is PostgreSQL. `append` reports a
 * duplicate instead of failing: the entry is already there, which is the
 * outcome a retry wanted.
 */
export interface AlertHistoryStore {
  read(): Promise<readonly AlertRecord[]>;
  append(record: AlertRecord): Promise<AlertWriteResult>;
}

/**
 * The idempotency key of one history entry.
 *
 * A transition is identified by the alert, its status and the instant it was
 * recorded at: an opening and its resolution differ, and two evaluations of
 * the same window at the same instant are the same transition. A retry that
 * recomputes it therefore collides instead of appending a second copy.
 */
export function alertDedupeKey(record: AlertRecord): string {
  return `${record.alertId}|${record.status}|${record.transition}|${record.timestamp}`;
}

/**
 * A JSONL file. One entry per line, append-only.
 *
 * A malformed line is skipped: one corrupt entry must not hide the rest of the
 * history. A missing file is an empty history, not an error.
 */
export function createFileAlertHistoryStore(path: string): AlertHistoryStore {
  const readLines = (): string[] => {
    try {
      return readFileSync(path, 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '');
    } catch {
      return [];
    }
  };

  return {
    async read() {
      const records: AlertRecord[] = [];

      for (const line of readLines()) {
        try {
          const parsed: unknown = JSON.parse(line);

          if (
            typeof parsed === 'object' &&
            parsed !== null &&
            typeof (parsed as AlertRecord).alertId === 'string' &&
            typeof (parsed as AlertRecord).status === 'string'
          ) {
            records.push(parsed as AlertRecord);
          }
        } catch {
          // One corrupt line is skipped, never repaired and never echoed.
        }
      }

      return records;
    },
    async append(record) {
      try {
        mkdirSync(dirname(path), { recursive: true });
        appendFileSync(path, `${JSON.stringify(record)}\n`, 'utf8');

        return { ok: true };
      } catch {
        // The path, the contents and the reason are not echoed.
        return { ok: false, reason: 'The alert history could not be written.' };
      }
    },
  };
}

/** An in-memory history, for tests and for a deployment without a database. */
export function createMemoryAlertHistoryStore(
  initial: readonly AlertRecord[] = [],
): AlertHistoryStore & { readonly entries: AlertRecord[] } {
  const entries: AlertRecord[] = [...initial];
  const keys = new Set(entries.map(alertDedupeKey));

  return {
    entries,
    read: async () => [...entries],
    append: async (record) => {
      const key = alertDedupeKey(record);

      if (keys.has(key)) {
        return { ok: true, duplicate: true };
      }

      keys.add(key);
      entries.push(record);

      return { ok: true };
    },
  };
}
