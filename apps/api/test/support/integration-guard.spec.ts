import { describe, expect, it } from 'vitest';

import { checkIntegrationDatabase } from './integration-guard.js';

/**
 * The strict-mode switch of the integration suite.
 *
 * Without `REQUIRE_INTEGRATION=1` a missing database only skips the suite,
 * which keeps the developer workflow unchanged. With it, the suite must fail:
 * a green run with every test skipped is not evidence that anything ran.
 */

const UNREACHABLE = 'postgresql://nobody:nothing@127.0.0.1:1/does_not_exist';

describe('checkIntegrationDatabase', () => {
  it('IG-01: without a database and without strict mode, the suite may be skipped', async () => {
    const result = await checkIntegrationDatabase({
      connectionString: undefined,
      required: false,
    });

    expect(result).toEqual({
      reachable: false,
      reason: 'DATABASE_URL is not set',
    });
  });

  it('IG-02: with strict mode and no DATABASE_URL, it fails', async () => {
    await expect(
      checkIntegrationDatabase({ connectionString: undefined, required: true }),
    ).rejects.toThrow(/DATABASE_URL is not set/);
  });

  it('IG-03: with strict mode and an unreachable database, it fails', async () => {
    await expect(
      checkIntegrationDatabase({
        connectionString: UNREACHABLE,
        required: true,
      }),
    ).rejects.toThrow(/cannot reach the database/);
  });

  it('IG-04: the failure never contains a password', async () => {
    const message = await checkIntegrationDatabase({
      connectionString: UNREACHABLE,
      required: true,
    }).then(
      () => '',
      (error: unknown) => (error instanceof Error ? error.message : ''),
    );

    expect(message).not.toContain('nothing');
    expect(message).toMatch(/cannot reach the database/);
  });

  it('IG-05: without strict mode, an unreachable database only skips', async () => {
    const result = await checkIntegrationDatabase({
      connectionString: UNREACHABLE,
      required: false,
    });

    expect(result.reachable).toBe(false);
    expect(result.reachable ? '' : result.reason).toMatch(
      /cannot reach the database/,
    );
  });

  it('IG-06: a reachable database is reported as reachable', async () => {
    const connectionString = process.env.DATABASE_URL;

    if (!connectionString) {
      // Nothing to prove without a database; the other cases cover the logic.
      return;
    }

    const result = await checkIntegrationDatabase({
      connectionString,
      required: true,
    });

    expect(result).toEqual({ reachable: true });
  });
});
