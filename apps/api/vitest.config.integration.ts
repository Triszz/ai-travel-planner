import 'dotenv/config';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.integration-spec.ts'],
    // Every spec shares one database, and some count rows globally (PGI-06) or
    // look for lock waits (PIA-01). Running files in parallel makes both flaky,
    // so the integration suite runs one file at a time.
    fileParallelism: false,
    // Fails the run when REQUIRE_INTEGRATION=1 and no database is reachable,
    // so a fully skipped suite is never green in CI.
    globalSetup: ['./test/support/integration-global-setup.ts'],
  },
});
