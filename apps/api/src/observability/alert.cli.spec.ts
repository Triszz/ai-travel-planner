import { describe, expect, it } from 'vitest';

import {
  describeRecord,
  exitCodeOf,
  parseAlertCliArguments,
} from './alert.cli.js';
import { createMemoryAlertHistoryStore } from './alerting.js';
import { evaluateOnce, type EvaluationLease } from './evaluator.js';
import { createMemoryEvaluationLog } from './file-evaluator.js';
import type { MetricEvent } from './metrics.js';
import type { TelemetryStore } from './telemetry-store.js';

const NOW = Date.parse('2026-12-20T00:00:00.000Z');
const at = (offsetMs: number): string => new Date(NOW + offsetMs).toISOString();

function storeOf(events: readonly MetricEvent[]): TelemetryStore {
  return {
    read: async () => ({
      events,
      parseErrors: [],
      linesKept: events.length,
      modifiedAt: at(-1000),
      error: null,
    }),
  };
}

/** `good` of `count` runs finish in 100 ms; the rest take 80 s. */
function runs(count: number, good: number): MetricEvent[] {
  const events: MetricEvent[] = [];

  for (let index = 0; index < count; index += 1) {
    events.push({
      timestamp: at(-120_000),
      eventName: 'run.started',
      runId: `r${index}`,
      attributes: {},
    });
    events.push({
      timestamp: at(-60_000),
      eventName: 'run.completed',
      runId: `r${index}`,
      durationMs: index < good ? 100 : 80_000,
      attributes: {},
    });
  }

  return events;
}

const breachedStore = (): TelemetryStore => storeOf(runs(10, 2));
const healthyStore = (): TelemetryStore => storeOf(runs(10, 10));

/** A lease that always grants, for the cases about the evaluation itself. */
const freeLease: EvaluationLease = {
  acquire: async () => ({ release: async () => undefined }),
};

/** A lease that is already held by someone else. */
const heldLease: EvaluationLease = { acquire: async () => null };

function options(
  overrides: Partial<Parameters<typeof evaluateOnce>[0]> = {},
): Parameters<typeof evaluateOnce>[0] {
  return {
    telemetry: breachedStore(),
    history: createMemoryAlertHistoryStore(),
    lease: freeLease,
    log: createMemoryEvaluationLog(),
    source: 'rehearsal',
    now: () => NOW,
    holder: 'test:1',
    ...overrides,
  };
}

describe('alert CLI arguments and output', () => {
  it('AC-01: --rehearsal is the only accepted argument', () => {
    expect(parseAlertCliArguments([])).toEqual({ rehearsal: false });
    expect(parseAlertCliArguments(['--rehearsal'])).toEqual({
      rehearsal: true,
    });
    expect(parseAlertCliArguments(['--force'])).toEqual({
      error: 'Unknown argument: --force',
    });
  });

  it('AC-06: the summary line carries the outcome, never a path or a payload', async () => {
    const record = await evaluateOnce(options());
    const line = describeRecord(record);

    expect(line).toContain('outcome=recorded');
    expect(line).toContain('source=rehearsal');
    expect(line).toContain('slo=BREACHED');
    expect(line).not.toContain('\\');
    expect(line).not.toContain('/');
  });

  it('AC-07: exit codes separate recorded, failed and lock-skipped', () => {
    const base = {
      evaluatedAt: at(0),
      source: 'production' as const,
      sloState: 'BREACHED' as const,
      measuredPercent: 20,
      eligible: 10,
      good: 2,
      transition: 'opened' as const,
      alertId: 'a',
      durationMs: 1,
      detail: null,
    };

    expect(exitCodeOf({ ...base, outcome: 'recorded' })).toBe(0);
    expect(exitCodeOf({ ...base, outcome: 'insufficient_data' })).toBe(0);
    expect(exitCodeOf({ ...base, outcome: 'failed' })).toBe(1);
    // A lock skip is not an error: the other run is doing the work.
    expect(exitCodeOf({ ...base, outcome: 'skipped_locked' })).toBe(3);
  });
});

describe('one evaluation', () => {
  it('AC-02: a breach opens an alert, labelled by source', async () => {
    const history = createMemoryAlertHistoryStore();
    const record = await evaluateOnce(options({ history }));

    expect(record.outcome).toBe('recorded');
    expect(record.transition).toBe('opened');
    expect(history.entries).toHaveLength(1);
    expect(history.entries[0]?.source).toBe('rehearsal');
    expect(history.entries[0]?.status).toBe('firing');
  });

  it('AC-03: a second evaluation of the same breach records no new alert', async () => {
    const history = createMemoryAlertHistoryStore();
    const run = options({ history });

    await evaluateOnce(run);
    // The next evaluation sees the open alert, one minute later.
    await evaluateOnce({ ...run, now: () => NOW + 60_000 });

    // One opened, one updated: still one alert id.
    const entries = history.entries;
    expect(entries).toHaveLength(2);
    expect(new Set(entries.map((entry) => entry.alertId)).size).toBe(1);
  });

  it('AC-04: a healthy evaluation after a breach resolves it, once', async () => {
    const history = createMemoryAlertHistoryStore();

    await evaluateOnce(options({ history }));
    await evaluateOnce({
      ...options({ history }),
      telemetry: healthyStore(),
      now: () => NOW + 1000,
    });
    await evaluateOnce({
      ...options({ history }),
      telemetry: healthyStore(),
      now: () => NOW + 2000,
    });

    const resolved = history.entries.filter(
      (entry) => entry.status === 'resolved',
    );
    expect(resolved).toHaveLength(1);
  });

  it('AC-05: an unavailable stream is reported, not treated as healthy', async () => {
    const history = createMemoryAlertHistoryStore();
    const record = await evaluateOnce(
      options({
        history,
        telemetry: {
          read: async () => ({
            events: [],
            parseErrors: [],
            linesKept: 0,
            modifiedAt: null,
            error: { code: 'NOT_FOUND', message: 'No telemetry file.' },
          }),
        },
      }),
    );

    expect(record.outcome).toBe('insufficient_data');
    expect(record.detail).toContain('NOT_FOUND');
    expect(history.entries).toHaveLength(0);
  });

  it('AC-08: insufficient data neither opens nor resolves an alert', async () => {
    const history = createMemoryAlertHistoryStore();
    const record = await evaluateOnce(
      options({ history, telemetry: storeOf([]) }),
    );

    expect(record.outcome).toBe('insufficient_data');
    expect(record.sloState).toBe('INSUFFICIENT_DATA');
    expect(history.entries).toHaveLength(0);
  });

  it('AC-09: a held lease makes the second evaluation do nothing', async () => {
    const history = createMemoryAlertHistoryStore();
    const record = await evaluateOnce(options({ history, lease: heldLease }));

    expect(record.outcome).toBe('skipped_locked');
    expect(history.entries).toHaveLength(0);
  });

  it('AC-10: a retry of the same transition is idempotent', async () => {
    // A history that already holds the transition the retry recomputes.
    const history = createMemoryAlertHistoryStore();
    const first = await evaluateOnce(options({ history }));

    expect(first.outcome).toBe('recorded');

    // Re-running at the same instant replays the same state: the update it
    // computes is a new entry (a later timestamp), never a second opening.
    const retry = await evaluateOnce(options({ history }));

    expect(retry.outcome).toBe('recorded');
    expect(
      history.entries.filter((entry) => entry.transition === 'opened'),
    ).toHaveLength(1);
  });

  it('AC-11: the lease is released even when the evaluation fails', async () => {
    let released = false;
    const lease: EvaluationLease = {
      acquire: async () => ({
        release: async () => {
          released = true;
        },
      }),
    };

    await evaluateOnce(
      options({
        lease,
        telemetry: {
          read: async () => {
            throw new Error('storage on fire');
          },
        },
      }),
    );

    expect(released).toBe(true);
  });

  it('AC-12: a failing history write is a failure, and the alert is not lost silently', async () => {
    const record = await evaluateOnce(
      options({
        history: {
          read: async () => [],
          append: async () => ({ ok: false, reason: 'disk full' }),
        },
      }),
    );

    expect(record.outcome).toBe('failed');
    expect(exitCodeOf(record)).toBe(1);
  });
});
