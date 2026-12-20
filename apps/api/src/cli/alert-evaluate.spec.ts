import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { main } from './alert-evaluate.js';

/**
 * The CLI's configuration gate.
 *
 * These cases never reach a database: they check what the process decides
 * before it opens one, and that a misconfiguration is a clear exit code
 * instead of a stack trace or a silent fallback.
 */
describe('alert:evaluate configuration', () => {
  it('CE-01: production without DATABASE_URL fails closed, with no connection string', async () => {
    const code = await main([], { NODE_ENV: 'production' });

    expect(code).toBe(2);
  });

  it('CE-02: production with the file backend is refused', async () => {
    expect(
      await main([], {
        NODE_ENV: 'production',
        OBSERVABILITY_STORAGE: 'file',
      }),
    ).toBe(2);
  });

  it('CE-03: an unknown storage mode is refused', async () => {
    expect(await main([], { OBSERVABILITY_STORAGE: 'sqlite' })).toBe(2);
  });

  it('CE-04: an unknown argument is refused', async () => {
    expect(await main(['--force'], {})).toBe(2);
  });

  it('CE-05: an explicit file backend runs locally and records its outcome', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'atp-cli-'));

    try {
      const code = await main([], {
        OBSERVABILITY_STORAGE: 'file',
        AGENT_TELEMETRY_PATH: join(directory, 'telemetry.jsonl'),
        AGENT_ALERT_HISTORY_PATH: join(directory, 'alerts.jsonl'),
        AGENT_OBSERVABILITY_STATE_PATH: join(directory, 'lease.json'),
      });

      // No telemetry yet: insufficient data, which is a success, not a failure.
      expect(code).toBe(0);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
