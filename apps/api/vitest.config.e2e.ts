import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // No spend cap in tests: these suites drive the real app with fake model
    // ids that no price table lists, and a cap that cannot price a call
    // refuses it. The cap's own behaviour is tested directly, with an
    // injected ledger (`spend-cap.spec.ts`, `agent-loop.spec.ts` AL-43).
    env: { MODEL_SPEND_CAP_USD: '0' },
  },
});
