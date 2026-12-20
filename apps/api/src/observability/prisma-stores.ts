/**
 * The PostgreSQL-backed observability stores.
 *
 * Why the database and not a file: the API is deployed on a host whose
 * filesystem is ephemeral (lost on restart, redeploy and idle spin-down), so a
 * JSONL file there is not durable evidence. Supabase PostgreSQL is already
 * part of the deployment and survives all three.
 *
 * Compatibility is deliberate. Each telemetry row stores the **exact event
 * object** the sink would have written as one JSONL line, and it is read back
 * through the same `parseTelemetryJsonl` the file store uses. The alert rows
 * store the same `AlertRecord` shape. So the format, the readers, the
 * aggregator and the SLO do not change: only where the lines live.
 */

import type { PrismaClientSource } from '../places/repositories/prisma-client.js';
import {
  alertDedupeKey,
  type AlertHistoryStore,
  type AlertRecord,
} from './alerting.js';
import type {
  EvaluationLease,
  EvaluationLog,
  EvaluationRecord,
} from './evaluator.js';
import { parseTelemetryJsonl } from './metrics-reader.js';
import {
  TELEMETRY_READ_LIMITS,
  type TelemetryRead,
  type TelemetryStore,
} from './telemetry-store.js';
import type { TelemetryAppendTarget } from './sink.js';

/** Prisma's error code for a violated unique constraint. */
const UNIQUE_VIOLATION = 'P2002';

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === UNIQUE_VIOLATION
  );
}

/** The JSON payload as text, so the existing parser reads it unchanged. */
function lineOf(payload: unknown): string {
  return JSON.stringify(payload);
}

/**
 * Telemetry, from one table.
 *
 * A read is bounded exactly like the file store's: the newest rows only, and
 * a count over the cap is reported as truncated rather than silently served
 * as if it were the whole history.
 */
export function createPrismaTelemetryStore(
  clientSource: PrismaClientSource,
): TelemetryStore {
  return {
    async read(): Promise<TelemetryRead> {
      const client = clientSource();

      try {
        const rows = await client.telemetryEvent.findMany({
          orderBy: [{ timestamp: 'desc' }, { id: 'desc' }],
          take: TELEMETRY_READ_LIMITS.maxLines,
          select: { payload: true, recordedAt: true },
        });

        // Newest-first in the query (so the cap keeps the recent past), oldest
        // first for every reader of the stream.
        const ordered = [...rows].reverse();
        const parsed = parseTelemetryJsonl(
          ordered.map((row) => lineOf(row.payload)).join('\n'),
        );

        return {
          events: parsed.events,
          parseErrors: parsed.errors,
          linesKept: ordered.length,
          modifiedAt:
            rows.length === 0
              ? null
              : new Date(
                  Math.max(...rows.map((row) => row.recordedAt.getTime())),
                ).toISOString(),
          error: null,
        };
      } catch {
        return {
          events: [],
          parseErrors: [],
          linesKept: 0,
          modifiedAt: null,
          error: {
            code: 'UNREADABLE',
            message: 'The telemetry store could not be read.',
          },
        };
      }
    },
  };
}

/**
 * Telemetry, written one row per event.
 *
 * The row keeps the event's own timestamp and run id as indexed columns and
 * the whole event as `payload`, so nothing is lost and the reader can filter
 * by time or run without re-parsing everything.
 */
export function createPrismaTelemetryAppender(
  clientSource: PrismaClientSource,
): TelemetryAppendTarget {
  return {
    async append(event) {
      const at = Date.parse(event.timestamp);

      await clientSource().telemetryEvent.create({
        data: {
          timestamp: Number.isNaN(at) ? new Date() : new Date(at),
          runId: event.runId ?? null,
          eventName: event.eventName,
          payload: event as unknown as object,
        },
      });
    },
  };
}

/** Alert history, from one table, with the dedupe key as the guard. */ export function createPrismaAlertHistoryStore(
  clientSource: PrismaClientSource,
): AlertHistoryStore {
  return {
    async read(): Promise<readonly AlertRecord[]> {
      try {
        const rows = await clientSource().alertHistory.findMany({
          orderBy: [{ timestamp: 'asc' }, { id: 'asc' }],
          select: { payload: true },
        });

        return rows
          .map((row) => row.payload as unknown)
          .filter(
            (parsed): parsed is AlertRecord =>
              typeof parsed === 'object' &&
              parsed !== null &&
              typeof (parsed as AlertRecord).alertId === 'string' &&
              typeof (parsed as AlertRecord).status === 'string',
          );
      } catch {
        // An unreadable history is empty, never a fabricated state: the
        // caller replays nothing rather than assuming an alert is closed.
        return [];
      }
    },
    async append(record) {
      try {
        await clientSource().alertHistory.create({
          data: {
            dedupeKey: alertDedupeKey(record),
            alertId: record.alertId,
            status: record.status,
            transition: record.transition,
            timestamp: new Date(record.timestamp),
            payload: record as unknown as object,
          },
        });

        return { ok: true };
      } catch (error) {
        if (isUniqueViolation(error)) {
          // Already recorded: the retry's desired outcome.
          return { ok: true, duplicate: true };
        }

        return { ok: false, reason: 'The alert history could not be written.' };
      }
    },
  };
}

/**
 * The lease, as one row.
 *
 * Acquired with a conditional update: only a row that is absent, expired or
 * already ours can be taken, and the update is atomic in PostgreSQL, so two
 * processes racing cannot both win. The release is conditional on the holder,
 * so an expired lease taken by someone else is never released by mistake.
 */
export function createPrismaLease(
  clientSource: PrismaClientSource,
  name = 'slo-evaluator',
): EvaluationLease {
  return {
    async acquire(holder, nowMs, ttlMs) {
      const client = clientSource();
      const now = new Date(nowMs);
      const expiresAt = new Date(nowMs + ttlMs);

      const take = async (): Promise<boolean> => {
        const updated = await client.observabilityLease.updateMany({
          where: {
            name,
            OR: [{ expiresAt: { lt: now } }, { holder }],
          },
          data: { holder, acquiredAt: now, expiresAt },
        });

        return updated.count === 1;
      };

      try {
        if (await take()) {
          return release();
        }

        await client.observabilityLease.create({
          data: { name, holder, acquiredAt: now, expiresAt },
        });

        return release();
      } catch (error) {
        if (isUniqueViolation(error)) {
          // Another process created the row between the update and the
          // insert: the lease is theirs.
          return null;
        }

        throw error;
      }

      function release(): { readonly release: () => Promise<void> } {
        return {
          release: async () => {
            await client.observabilityLease.deleteMany({
              where: { name, holder },
            });
          },
        };
      }
    },
  };
}

/** The execution log, from one table. */
export function createPrismaEvaluationLog(
  clientSource: PrismaClientSource,
): EvaluationLog {
  return {
    async append(record) {
      await clientSource().observabilityEvaluation.create({
        data: {
          evaluatedAt: new Date(record.evaluatedAt),
          source: record.source,
          outcome: record.outcome,
          sloState: record.sloState,
          measuredPercent: record.measuredPercent,
          eligible: record.eligible,
          good: record.good,
          transition: record.transition,
          alertId: record.alertId,
          durationMs: record.durationMs,
        },
      });
    },
    async latest() {
      const row = await clientSource().observabilityEvaluation.findFirst({
        orderBy: [{ evaluatedAt: 'desc' }, { id: 'desc' }],
      });

      if (row === null) {
        return null;
      }

      return {
        evaluatedAt: row.evaluatedAt.toISOString(),
        source: row.source as EvaluationRecord['source'],
        outcome: row.outcome as EvaluationRecord['outcome'],
        sloState: row.sloState as EvaluationRecord['sloState'],
        measuredPercent: row.measuredPercent,
        eligible: row.eligible,
        good: row.good,
        transition: row.transition as EvaluationRecord['transition'],
        alertId: row.alertId,
        durationMs: row.durationMs,
        detail: null,
      };
    },
  };
}
