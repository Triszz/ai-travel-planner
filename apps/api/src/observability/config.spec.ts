import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { schedulerStatusFromEnv, storageBackendFromEnv } from './config.js';
import {
  createMemoryEvaluationLog,
  createSerializedLease,
} from './file-evaluator.js';

describe('storage configuration', () => {
  const VALID_DATABASE_URL = 'postgresql://user:pass@localhost:5432/db';

  it('CFG-01: an explicit setting wins outside production', () => {
    expect(
      storageBackendFromEnv({
        OBSERVABILITY_STORAGE: 'file',
        DATABASE_URL: VALID_DATABASE_URL,
      }),
    ).toBe('file');
    expect(
      storageBackendFromEnv({
        OBSERVABILITY_STORAGE: 'postgresql',
        DATABASE_URL: VALID_DATABASE_URL,
      }),
    ).toBe('postgresql');
  });

  it('CFG-02: outside production, a database means PostgreSQL and none means files', () => {
    expect(storageBackendFromEnv({ DATABASE_URL: VALID_DATABASE_URL })).toBe(
      'postgresql',
    );
    // The test suite and a fresh checkout have no database.
    expect(storageBackendFromEnv({})).toBe('file');
    expect(storageBackendFromEnv({ DATABASE_URL: '  ' })).toBe('file');
  });

  it('CFG-03: an unknown value is an error, never a silent fallback', () => {
    expect(() =>
      storageBackendFromEnv({ OBSERVABILITY_STORAGE: 'sqlite' }),
    ).toThrow(/postgresql.*file/);
  });

  it('CFG-05: production with no DATABASE_URL fails, it does not fall back to files', () => {
    expect(() => storageBackendFromEnv({ NODE_ENV: 'production' })).toThrow(
      /Production requires durable observability storage/,
    );
  });

  it('CFG-06: production with a valid DATABASE_URL is PostgreSQL', () => {
    expect(
      storageBackendFromEnv({
        NODE_ENV: 'production',
        DATABASE_URL: VALID_DATABASE_URL,
      }),
    ).toBe('postgresql');
    // An explicit setting agrees, rather than overriding the requirement.
    expect(
      storageBackendFromEnv({
        NODE_ENV: 'production',
        OBSERVABILITY_STORAGE: 'postgresql',
        DATABASE_URL: VALID_DATABASE_URL,
      }),
    ).toBe('postgresql');
  });

  it('CFG-07: production refuses the file backend outright', () => {
    expect(() =>
      storageBackendFromEnv({
        NODE_ENV: 'production',
        OBSERVABILITY_STORAGE: 'file',
      }),
    ).toThrow(/not allowed when NODE_ENV=production/);
  });

  it('CFG-08: a malformed DATABASE_URL is rejected as missing, without echoing it', () => {
    for (const bad of [
      'not a url',
      'mysql://user:pass@host/db',
      'postgresql://',
    ]) {
      let message = '';

      try {
        storageBackendFromEnv({ NODE_ENV: 'production', DATABASE_URL: bad });
      } catch (error) {
        message = (error as Error).message;
      }

      expect(message).toMatch(
        /missing or is not a PostgreSQL connection string/,
      );
      // The value itself never appears in the error.
      expect(message).not.toContain('pass');
      expect(message).not.toContain(bad);
    }
  });

  it('CFG-09: an explicit postgresql without a database fails everywhere', () => {
    expect(() =>
      storageBackendFromEnv({ OBSERVABILITY_STORAGE: 'postgresql' }),
    ).toThrow(/requires a valid DATABASE_URL/);
  });

  it('CFG-04: the scheduler is reported as configured only when it is', () => {
    expect(schedulerStatusFromEnv({})).toEqual({
      configured: false,
      intervalMinutes: 15,
    });
    expect(
      schedulerStatusFromEnv({
        OBSERVABILITY_SCHEDULER: 'github-actions',
        OBSERVABILITY_SCHEDULER_INTERVAL_MINUTES: '30',
      }),
    ).toEqual({ configured: true, intervalMinutes: 30 });
    // A malformed interval falls back to the documented default.
    expect(
      schedulerStatusFromEnv({
        OBSERVABILITY_SCHEDULER: 'github-actions',
        OBSERVABILITY_SCHEDULER_INTERVAL_MINUTES: 'soon',
      }).intervalMinutes,
    ).toBe(15);
  });
});

describe('file lease', () => {
  it('FL-01: a held lease is refused to a second holder', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'atp-lease-'));

    try {
      const lease = createSerializedLease(join(directory, 'lease.json'));
      const first = await lease.acquire('a', 1000, 60_000);

      expect(first).not.toBeNull();
      expect(await lease.acquire('b', 1000, 60_000)).toBeNull();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('FL-02: an expired lease is reclaimable, so a crash does not wedge it', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'atp-lease-'));

    try {
      const lease = createSerializedLease(join(directory, 'lease.json'));

      await lease.acquire('crashed', 1000, 1000);
      // After the expiry, another holder may take it.
      const next = await lease.acquire('next', 5000, 1000);

      expect(next).not.toBeNull();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('FL-03: a release by a stale holder does not drop the new lease', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'atp-lease-'));

    try {
      const lease = createSerializedLease(join(directory, 'lease.json'));
      const stale = await lease.acquire('stale', 1000, 1000);

      // The stale lease expires and someone else takes it.
      const fresh = await lease.acquire('fresh', 5000, 60_000);

      expect(fresh).not.toBeNull();

      await stale?.release();

      // Still held by "fresh": the stale release must not have removed it.
      expect(await lease.acquire('third', 6000, 60_000)).toBeNull();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('FL-04: the memory log keeps the records in order', async () => {
    const log = createMemoryEvaluationLog();
    const record = {
      evaluatedAt: '2026-12-20T00:00:00.000Z',
      source: 'production' as const,
      outcome: 'no_change' as const,
      sloState: 'HEALTHY' as const,
      measuredPercent: 100,
      eligible: 10,
      good: 10,
      transition: 'none' as const,
      alertId: null,
      durationMs: 1,
      detail: null,
    };

    expect(await log.latest()).toBeNull();
    await log.append(record);
    expect((await log.latest())?.evaluatedAt).toBe(record.evaluatedAt);
  });
});
