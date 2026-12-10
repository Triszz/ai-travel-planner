import { createPrismaClient } from '../../src/places/repositories/prisma-client.js';

/**
 * The one guard of the PostgreSQL integration suite.
 *
 * By default a missing database only skips the suite, so a developer without
 * Docker keeps the ordinary workflow. When `REQUIRE_INTEGRATION=1` is set (CI
 * sets it), a missing or unreachable database is an ERROR: a suite that
 * silently skips every test must never be reported as green.
 *
 * The check is a real round trip to the database, never just the presence of
 * the environment variable, and no message ever contains the connection
 * string or a password.
 */

export interface IntegrationDatabaseCheck {
  connectionString: string | undefined;
  /** True when a missing database must fail instead of skipping. */
  required: boolean;
}

export type IntegrationDatabaseResult =
  | { reachable: true }
  | { reachable: false; reason: string };

/** True when the caller asked for the strict behaviour. */
export function integrationRequired(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.REQUIRE_INTEGRATION === '1';
}

export async function checkIntegrationDatabase(
  check: IntegrationDatabaseCheck,
): Promise<IntegrationDatabaseResult> {
  const strict = check.required ? ' (REQUIRE_INTEGRATION=1)' : '';
  const connectionString = check.connectionString;

  if (!connectionString) {
    const reason = `DATABASE_URL is not set${strict}`;

    if (check.required) {
      throw new Error(reason);
    }

    return { reachable: false, reason };
  }

  try {
    const prisma = createPrismaClient(connectionString);

    try {
      await prisma.$queryRaw`SELECT 1`;
    } finally {
      await prisma.$disconnect();
    }
  } catch {
    // The error is deliberately not repeated: a driver message can contain
    // the host, the user or the password.
    const reason = `cannot reach the database at DATABASE_URL${strict}`;

    if (check.required) {
      throw new Error(reason);
    }

    return { reachable: false, reason };
  }

  return { reachable: true };
}
