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
    // No spend cap in tests: these suites drive the real app with fake model
    // ids that no price table lists, and a cap that cannot price a call
    // refuses it. The cap's own behaviour is tested directly, with an
    // injected ledger (`spend-cap.spec.ts`, `agent-loop.spec.ts` AL-43).
    env: { MODEL_SPEND_CAP_USD: '0' },
    // Fails the run when REQUIRE_INTEGRATION=1 and no database is reachable,
    // so a fully skipped suite is never green in CI.
    globalSetup: ['./test/support/integration-global-setup.ts'],
  },
});
