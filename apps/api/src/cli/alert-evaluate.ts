/**
 * The `alert:evaluate` entry point.
 *
 * It reads the telemetry and alert paths from the environment, exactly like
 * the API module does, so an evaluation writes to the same history the
 * dashboard reads. Storage is chosen by the same rule as the API: PostgreSQL
 * when `DATABASE_URL` is set (the deployment), files otherwise (a checkout).
 *
 * Exit codes are for the scheduler:
 * - `0` the evaluation ran and recorded its outcome (including no change);
 * - `1` it ran but could not record (storage failure);
 * - `2` the arguments were wrong;
 * - `3` another evaluation held the lease, so this one did nothing.
 *
 * `--rehearsal` only changes the label on the record, so an entry produced to
 * demonstrate the mechanism is never mistaken for a production alert.
 */

import { PrismaClientProvider } from '../places/repositories/prisma-client.js';
import type { PrismaClientSource } from '../places/repositories/prisma-client.js';
import { createFileAlertHistoryStore } from '../observability/alerting.js';
import {
  describeRecord,
  exitCodeOf,
  parseAlertCliArguments,
} from '../observability/alert.cli.js';
import {
  evaluateOnce,
  type EvaluationSource,
} from '../observability/evaluator.js';
import {
  createMemoryEvaluationLog,
  createSerializedLease,
} from '../observability/file-evaluator.js';
import {
  alertHistoryPathFromEnv,
  leasePathFromEnv,
  storageBackendFromEnv,
  telemetryPathFromEnv,
} from '../observability/observability.module.js';
import type { StorageBackend } from '../observability/config.js';
import {
  createPrismaAlertHistoryStore,
  createPrismaEvaluationLog,
  createPrismaLease,
  createPrismaTelemetryStore,
} from '../observability/prisma-stores.js';
import { createFileTelemetryStore } from '../observability/telemetry-store.js';
import {
  alertNotifierFromEnv,
  deliveryLogLine,
} from '../observability/notifier.js';

export async function main(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const parsed = parseAlertCliArguments(argv);

  if ('error' in parsed) {
    process.stderr.write(`${parsed.error}\n`);

    return 2;
  }

  const source: EvaluationSource = parsed.rehearsal
    ? 'rehearsal'
    : 'production';

  let backend: StorageBackend;

  try {
    backend = storageBackendFromEnv(env);
  } catch (error) {
    // A configuration error is an operator's problem, not a crash: one clear
    // line, exit code 2. The message never contains a connection string.
    process.stderr.write(
      `configuration error: ${error instanceof Error ? error.message : 'invalid observability configuration'}\n`,
    );

    return 2;
  }

  // One client for the whole process, disconnected before it exits. Without a
  // database the file backend is used and no connection is opened.
  const prisma = backend === 'postgresql' ? new PrismaClientProvider() : null;
  const clientSource: PrismaClientSource = () => {
    if (prisma === null) {
      throw new Error('No database client is configured.');
    }

    return prisma.getClient();
  };

  try {
    const telemetry =
      prisma === null
        ? createFileTelemetryStore(telemetryPathFromEnv(env))
        : createPrismaTelemetryStore(clientSource);
    const history =
      prisma === null
        ? createFileAlertHistoryStore(alertHistoryPathFromEnv(env))
        : createPrismaAlertHistoryStore(clientSource);
    const lease =
      prisma === null
        ? createSerializedLease(leasePathFromEnv(env))
        : createPrismaLease(clientSource);
    const log =
      prisma === null
        ? createMemoryEvaluationLog()
        : createPrismaEvaluationLog(clientSource);

    const record = await evaluateOnce({
      telemetry,
      history,
      lease,
      log,
      source,
      now: () => Date.now(),
      holder: `cli:${process.pid}`,
      // Delivery is best-effort: without ALERT_WEBHOOK_URL the history is the
      // whole evidence, and a configured receiver is told once per transition.
      notifier: alertNotifierFromEnv(env, {
        log: (entry) => {
          process.stderr.write(deliveryLogLine(entry));
        },
      }),
    });

    process.stdout.write(`${describeRecord(record)}\n`);

    return exitCodeOf(record);
  } finally {
    await prisma?.onModuleDestroy();
  }
}

// Only when run as the CLI, so the function above stays testable by import.
if (process.argv[1]?.includes('alert-evaluate')) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
