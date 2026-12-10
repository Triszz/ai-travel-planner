import 'dotenv/config';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.integration-spec.ts'],
    // Fails the run when REQUIRE_INTEGRATION=1 and no database is reachable,
    // so a fully skipped suite is never green in CI.
    globalSetup: ['./test/support/integration-global-setup.ts'],
  },
});
