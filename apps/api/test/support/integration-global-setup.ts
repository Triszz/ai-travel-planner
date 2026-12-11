import {
  checkIntegrationDatabase,
  integrationRequired,
} from './integration-guard.js';

/**
 * Runs once before the PostgreSQL integration suite.
 *
 * With `REQUIRE_INTEGRATION=1` (CI) a missing or unreachable database makes
 * the whole run fail, so a suite of skipped tests can never be reported as
 * green. Without it, the suite keeps the developer behaviour: every spec
 * skips itself when no database is reachable.
 */
export default async function setup(): Promise<void> {
  const result = await checkIntegrationDatabase({
    connectionString: process.env.DATABASE_URL,
    required: integrationRequired(),
  });

  if (!result.reachable) {
    // Only reached when strict mode is off; the specs then skip themselves.
    console.warn(`Integration tests skipped: ${result.reason}`);
  }
}
