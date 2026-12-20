import { describe, expect, it } from 'vitest';

import {
  createFileAlertHistoryStore,
  createMemoryAlertHistoryStore,
  evaluateAlert,
  replayHistory,
  type AlertRecord,
  type AlertState,
} from './alerting.js';
import { evaluateSlo } from './slo.js';
import type { MetricEvent } from './metrics.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const NOW = Date.parse('2026-12-20T00:00:00.000Z');

const sloOf = (durationMs: number, count = 10, good = 5) => {
  const events: MetricEvent[] = [];

  for (let index = 0; index < count; index += 1) {
    events.push({
      timestamp: new Date(NOW - 60_000).toISOString(),
      eventName: 'run.started',
      runId: `r${index}`,
      attributes: {},
    });
    events.push({
      timestamp: new Date(NOW - 30_000).toISOString(),
      eventName: 'run.completed',
      runId: `r${index}`,
      durationMs: index < good ? 100 : durationMs,
      attributes: {},
    });
  }

  return evaluateSlo(events, NOW);
};

const EMPTY: AlertState = {
  open: null,
  lastEvaluatedAt: null,
  lastState: null,
};

describe('alert evaluation', () => {
  it('AL-01: a breach opens one alert with a stable id', () => {
    const result = evaluateAlert(EMPTY, sloOf(90_000));

    expect(result.transition).toBe('opened');
    expect(result.record?.status).toBe('firing');
    expect(result.record?.alertId).toBe(
      `ALERT-SLO-PLAN-LATENCY:${result.record?.timestamp}`,
    );
    expect(result.record?.source).toBe('production');
  });

  it('AL-02: a continuing breach updates instead of duplicating', () => {
    const first = evaluateAlert(EMPTY, sloOf(90_000));
    const second = evaluateAlert(first.state, sloOf(90_000));
    const third = evaluateAlert(second.state, sloOf(90_000));

    expect(second.transition).toBe('updated');
    expect(second.record?.alertId).toBe(first.record?.alertId);
    expect(second.record?.timestamp).toBe(first.record?.timestamp);
    expect(third.record?.evaluations).toBe(3);
    // Exactly one open alert exists.
    expect(third.state.open?.alertId).toBe(first.record?.alertId);
  });

  it('AL-03: recovery is recorded once and closes the alert', () => {
    const firing = evaluateAlert(EMPTY, sloOf(90_000));
    const resolved = evaluateAlert(firing.state, sloOf(100, 10, 10));

    expect(resolved.transition).toBe('resolved');
    expect(resolved.record?.status).toBe('resolved');
    expect(resolved.record?.alertId).toBe(firing.record?.alertId);
    expect(resolved.state.open).toBeNull();

    const again = evaluateAlert(resolved.state, sloOf(100, 10, 10));

    expect(again.transition).toBe('none');
    expect(again.record).toBeNull();
  });

  it('AL-04: insufficient data neither opens nor resolves', () => {
    const empty = evaluateSlo([], NOW);
    const fromNothing = evaluateAlert(EMPTY, empty);

    expect(fromNothing.transition).toBe('none');
    expect(fromNothing.state.open).toBeNull();

    const firing = evaluateAlert(EMPTY, sloOf(90_000));
    const unknown = evaluateAlert(firing.state, empty);

    expect(unknown.transition).toBe('none');
    // The open alert is kept: not knowing is not health.
    expect(unknown.state.open).not.toBeNull();
    expect(unknown.state.lastState).toBe('INSUFFICIENT_DATA');
  });

  it('AL-05: the worst percentage of a breach is kept', () => {
    const first = evaluateAlert(EMPTY, sloOf(90_000, 10, 5));
    const second = evaluateAlert(first.state, sloOf(90_000, 10, 2));

    expect(second.record?.worstPercent).toBe(20);
  });

  it('AL-06: a rehearsal is labelled as one', () => {
    const result = evaluateAlert(EMPTY, sloOf(90_000), { source: 'rehearsal' });

    expect(result.record?.source).toBe('rehearsal');
  });

  it('AL-07: the alert timestamp is the evaluation time, not a random one', () => {
    const result = evaluateAlert(EMPTY, sloOf(90_000));

    expect(result.record?.timestamp).toBe(new Date(NOW).toISOString());
    expect(result.record?.windowEnd).toBe(new Date(NOW).toISOString());
  });
});

describe('alert history', () => {
  it('AL-08: a file history survives a new store instance', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'atp-alert-'));
    const path = join(directory, 'alerts.jsonl');

    try {
      const first = createFileAlertHistoryStore(path);
      const record = evaluateAlert(EMPTY, sloOf(90_000)).record as AlertRecord;

      expect(await first.append(record)).toEqual({ ok: true });

      // A new instance, as after a restart.
      const second = createFileAlertHistoryStore(path);

      expect(await second.read()).toHaveLength(1);
      expect((await second.read())[0]?.alertId).toBe(record.alertId);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('AL-09: a corrupt line is skipped, not echoed, and the rest is kept', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'atp-alert-'));
    const path = join(directory, 'alerts.jsonl');

    try {
      const store = createFileAlertHistoryStore(path);
      const record = evaluateAlert(EMPTY, sloOf(90_000)).record as AlertRecord;

      await store.append(record);

      const appendOnly = createFileAlertHistoryStore(path);

      // Write a broken line after the good one.
      const { appendFileSync } = require('node:fs') as typeof import('node:fs');

      appendFileSync(path, '{"secret":"AIzaFAKEfakeFAKEfake"\n', 'utf8');

      const read = await appendOnly.read();

      expect(read).toHaveLength(1);
      expect(JSON.stringify(read)).not.toContain('AIza');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('AL-10: an unwritable path fails safely', async () => {
    const store = createFileAlertHistoryStore(
      join('nonexistent\u0000', 'alerts.jsonl'),
    );
    const record = evaluateAlert(EMPTY, sloOf(90_000)).record as AlertRecord;
    const result = await store.append(record);

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).not.toContain('nonexistent');
  });

  it('AL-11: a missing file is an empty history', async () => {
    const store = createFileAlertHistoryStore(
      join(tmpdir(), 'atp-alert-does-not-exist', 'alerts.jsonl'),
    );

    expect(await store.read()).toEqual([]);
  });

  it('AL-12: the history replays to the current state', async () => {
    const memory = createMemoryAlertHistoryStore();
    let state = EMPTY;

    for (const slo of [sloOf(90_000), sloOf(90_000), sloOf(100, 10, 10)]) {
      const result = evaluateAlert(state, slo);

      state = result.state;

      if (result.record !== null) {
        await memory.append(result.record);
      }
    }

    const replayed = replayHistory(await memory.read());

    expect(replayed.open).toBeNull();
    expect(memory.entries).toHaveLength(3);
  });

  it('AL-13: appending the same transition twice records it once', async () => {
    const memory = createMemoryAlertHistoryStore();
    const record = evaluateAlert(EMPTY, sloOf(90_000)).record as AlertRecord;

    expect(await memory.append(record)).toEqual({ ok: true });
    // A retry of the same evaluation is a duplicate, not a second alert.
    expect(await memory.append(record)).toEqual({ ok: true, duplicate: true });
    expect(await memory.read()).toHaveLength(1);
  });
});
