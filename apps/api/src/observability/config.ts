/**
 * Where observability data lives, decided from the environment.
 *
 * One rule, used by the API module, the agent's telemetry sink and the
 * evaluator CLI, so a process never writes to one place and reads from another.
 */

import { join } from 'node:path';

/** Which storage the deployment actually uses. Never a path. */
export type StorageBackend = 'postgresql' | 'file';

/** The variable that pins the backend explicitly. */
export const OBSERVABILITY_STORAGE_ENV = 'OBSERVABILITY_STORAGE';

/** The variable holding the connection string. Its value is never echoed. */
export const DATABASE_URL_ENV = 'DATABASE_URL';

/** True in a deployed process. The API image sets `NODE_ENV=production`. */
export function isProduction(env: NodeJS.ProcessEnv): boolean {
  return env.NODE_ENV?.trim().toLowerCase() === 'production';
}

/**
 * Whether a connection string is present and usable, without revealing it.
 *
 * Only the shape is checked: a non-empty value with a PostgreSQL scheme. The
 * value itself never appears in a message, a log or an error.
 */
export function hasUsableDatabaseUrl(env: NodeJS.ProcessEnv): boolean {
  const raw = env[DATABASE_URL_ENV]?.trim();

  if (raw === undefined || raw === '') {
    return false;
  }

  try {
    const url = new URL(raw);

    return (
      (url.protocol === 'postgresql:' || url.protocol === 'postgres:') &&
      url.hostname !== ''
    );
  } catch {
    return false;
  }
}

/**
 * The storage backend, or a configuration error.
 *
 * The rules, in order:
 *
 * - An unset value in production means PostgreSQL, and is then **required**:
 *   the deployed filesystem is ephemeral, so a missing database is a startup
 *   failure, never a quiet fallback to a JSONL file that will be lost.
 * - An explicit value must be `postgresql` or `file`; anything else is an error.
 * - `postgresql` requires a usable connection string, in every environment.
 * - `file` is refused in production, where it cannot be durable.
 * - Outside production, an unset value with no database selects files, which
 *   keeps a checkout and the test suite working.
 */
export function storageBackendFromEnv(env: NodeJS.ProcessEnv): StorageBackend {
  const configured = env[OBSERVABILITY_STORAGE_ENV]?.trim().toLowerCase();
  const production = isProduction(env);

  if (
    configured !== undefined &&
    configured !== '' &&
    configured !== 'postgresql' &&
    configured !== 'file'
  ) {
    throw new Error(
      `${OBSERVABILITY_STORAGE_ENV} must be "postgresql" or "file" when it is set.`,
    );
  }

  if (production && configured === 'file') {
    throw new Error(
      `The file backend is not allowed when NODE_ENV=production: the deployed filesystem is ephemeral, so telemetry and alert history would be lost. Set ${OBSERVABILITY_STORAGE_ENV}=postgresql and ${DATABASE_URL_ENV}.`,
    );
  }

  const wantsPostgres =
    configured === 'postgresql' ||
    ((configured === undefined || configured === '') &&
      (production || hasUsableDatabaseUrl(env)));

  if (wantsPostgres) {
    if (!hasUsableDatabaseUrl(env)) {
      throw new Error(
        production
          ? `Production requires durable observability storage, but ${DATABASE_URL_ENV} is missing or is not a PostgreSQL connection string.`
          : `${OBSERVABILITY_STORAGE_ENV}=postgresql requires a valid ${DATABASE_URL_ENV}.`,
      );
    }

    return 'postgresql';
  }

  return 'file';
}

/** The telemetry JSONL path, for the file backend. */
export function telemetryPathFromEnv(env: NodeJS.ProcessEnv): string {
  return (
    env.AGENT_TELEMETRY_PATH ??
    join(process.cwd(), 'logs', 'agent-telemetry.jsonl')
  );
}

/** The alert-history JSONL path, for the file backend. */
export function alertHistoryPathFromEnv(env: NodeJS.ProcessEnv): string {
  return (
    env.AGENT_ALERT_HISTORY_PATH ??
    join(process.cwd(), 'logs', 'agent-alerts.jsonl')
  );
}

/** The evaluator's lease and outcome state, for the file backend. */
export function leasePathFromEnv(env: NodeJS.ProcessEnv): string {
  return (
    env.AGENT_OBSERVABILITY_STATE_PATH ??
    join(process.cwd(), 'logs', 'agent-evaluator.state.jsonl')
  );
}

/** What the deployment provides for scheduling. */
export interface SchedulerStatus {
  readonly configured: boolean;
  readonly intervalMinutes: number;
}

/** The default evaluation interval, matching the scheduled workflow. */
export const DEFAULT_EVALUATION_INTERVAL_MINUTES = 15;

/**
 * The scheduler's status, from configuration.
 *
 * The scheduler is an external workflow, not this process, so this reports
 * whether it is configured and how often it runs, never when it runs next.
 */
export function schedulerStatusFromEnv(
  env: NodeJS.ProcessEnv,
): SchedulerStatus {
  const raw = env.OBSERVABILITY_SCHEDULER_INTERVAL_MINUTES;
  const parsed = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);

  return {
    configured: env.OBSERVABILITY_SCHEDULER === 'github-actions',
    intervalMinutes:
      Number.isFinite(parsed) && parsed > 0
        ? parsed
        : DEFAULT_EVALUATION_INTERVAL_MINUTES,
  };
}
