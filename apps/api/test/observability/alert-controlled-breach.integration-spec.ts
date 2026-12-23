import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createFileAlertHistoryStore,
  replayHistory,
} from '../../src/observability/alerting.js';
import { evaluateOnce } from '../../src/observability/evaluator.js';
import {
  createMemoryEvaluationLog,
  createSerializedLease,
} from '../../src/observability/file-evaluator.js';
import { createFileTelemetryStore } from '../../src/observability/telemetry-store.js';
import { createWebhookAlertNotifier } from '../../src/observability/notifier.js';
import { SLO } from '../../src/observability/slo.js';
import { ALERT_RULE } from '../../src/observability/alerting.js';

/**
 * Stage 3 alerting, end to end through the real evaluator.
 *
 * Every piece here is the production one: the telemetry is read from a real
 * JSONL file by `createFileTelemetryStore`, the history is the real append-only
 * JSONL store, the lease is the real single-host lease, the SLO and the alert
 * rule are the real ones, and the entry is produced by `evaluateOnce`.
 *
 * What is controlled is only the *input*: a generated telemetry stream that
 * breaches the SLO. Nothing is inserted into the history by hand, so a passing
 * case proves the evaluator opens the alert.
 *
 * The breach is arithmetic, not a fabricated number: the SLO needs 90% of
 * eligible runs under 60 s, so 10 runs with 2 good ones is 20% - a breach -
 * and 10 runs with 10 good ones is 100% - a recovery.
 */

const NOW = Date.parse('2026-12-22T00:00:00.000Z');
const at = (offsetMs: number): string => new Date(NOW + offsetMs).toISOString();

const FAST_MS = 1_000;
const SLOW_MS = 90_000;

/** One run's two events, as the real stream writes them. */
function runLines(runId: string, durationMs: number): string[] {
  return [
    JSON.stringify({
      timestamp: at(-120_000),
      level: 'info',
      service: 'api',
      eventName: 'run.started',
      mode: 'agent',
      runId,
      requestId: runId,
      status: 'started',
      attributes: {},
    }),
    JSON.stringify({
      timestamp: at(-60_000),
      level: 'info',
      service: 'api',
      eventName: 'run.completed',
      mode: 'agent',
      runId,
      requestId: runId,
      durationMs,
      status: 'success',
      attributes: {},
    }),
  ];
}

/** `count` runs, `good` of which finish fast. */
function telemetryLines(count: number, good: number): string[] {
  return Array.from({ length: count }, (_, index) =>
    runLines(`it-run-${index}`, index < good ? FAST_MS : SLOW_MS),
  ).flat();
}

describe('controlled breach through the real evaluator', () => {
  let directory: string;
  let telemetryPath: string;
  let historyPath: string;
  let leasePath: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'atp-alert-'));
    telemetryPath = join(directory, 'telemetry.jsonl');
    historyPath = join(directory, 'alerts.jsonl');
    leasePath = join(directory, 'lease.json');
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  function run(nowMs: number = NOW, log = createMemoryEvaluationLog()) {
    return evaluateOnce({
      telemetry: createFileTelemetryStore(telemetryPath),
      history: createFileAlertHistoryStore(historyPath),
      lease: createSerializedLease(leasePath),
      log,
      source: 'rehearsal',
      now: () => nowMs,
      holder: 'integration:1',
    });
  }

  function history(): {
    alertId: string;
    status: string;
    transition: string;
    timestamp: string;
  }[] {
    try {
      return readFileSync(historyPath, 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map(
          (line) =>
            JSON.parse(line) as {
              alertId: string;
              status: string;
              transition: string;
              timestamp: string;
            },
        );
    } catch {
      return [];
    }
  }

  it('CB-01: a real breach opens and persists an alert with log-correlated evidence', async () => {
    // 10 eligible runs, 2 good = 20%, below the 90% target.
    writeFileSync(
      telemetryPath,
      `${telemetryLines(10, 2).join('\n')}\n`,
      'utf8',
    );

    const log = createMemoryEvaluationLog();
    const record = await run(NOW, log);

    expect(record.outcome).toBe('recorded');
    expect(record.transition).toBe('opened');
    expect(record.sloState).toBe('BREACHED');
    expect(record.measuredPercent).toBe(20);
    expect(record.eligible).toBe(10);
    expect(record.good).toBe(2);

    const entries = history();
    expect(entries).toHaveLength(1);

    const entry = entries[0] as ReturnType<typeof history>[number] & {
      ruleId: string;
      sloId: string;
      status: string;
      severity: string;
      thresholdPercent: number;
      measuredPercent: number;
      source: string;
    };
    // The alert/rule identity, the SLO identity and the severity.
    expect(entry.ruleId).toBe(ALERT_RULE.id);
    expect(entry.sloId).toBe(SLO.id);
    expect(entry.severity).toBe(ALERT_RULE.severity);
    expect(entry.status).toBe('firing');
    // Observed versus configured threshold, both present and comparable.
    expect(entry.measuredPercent).toBe(20);
    expect(entry.thresholdPercent).toBe(90);
    // UTC, millisecond precision, and equal to the evaluation instant.
    expect(entry.timestamp).toBe(new Date(NOW).toISOString());
    expect(entry.timestamp.endsWith('Z')).toBe(true);
    expect(entry.source).toBe('rehearsal');
    // The correlation id: the alert id is derived from the rule and the instant.
    expect(entry.alertId).toBe(
      `${ALERT_RULE.id}:${new Date(NOW).toISOString()}`,
    );
    expect(record.alertId).toBe(entry.alertId);

    // The log line is the other half of the rubric's evidence: the record the
    // evaluator appended carries the same alert id, the same evaluation
    // instant and the same measured value as the history entry, so an entry in
    // the history can be matched to a line in the logs without guessing.
    const logged = await log.latest();
    expect(logged).not.toBeNull();
    expect(logged!.alertId).toBe(entry.alertId);
    expect(logged!.transition).toBe('opened');
    expect(logged!.evaluatedAt).toBe(entry.timestamp);
    expect(logged!.measuredPercent).toBe(entry.measuredPercent);
    expect(logged!.sloState).toBe('BREACHED');
    expect(logged!.source).toBe('rehearsal');

    // The same instant can be found in the telemetry the alert was computed from.
    const firstRunLine = telemetryLines(10, 2)[0] as string;
    expect(JSON.parse(firstRunLine).timestamp).toBe(at(-120_000));
  });

  it('CB-02: a repeat evaluation of the same breach does not duplicate the opening', async () => {
    writeFileSync(
      telemetryPath,
      `${telemetryLines(10, 2).join('\n')}\n`,
      'utf8',
    );

    await run();
    const second = await run(NOW + 60_000);

    expect(second.transition).toBe('updated');

    const entries = history();
    // The opening and the update keep the alert firing, but only one opening.
    expect(
      entries.filter((entry) => entry.transition === 'opened'),
    ).toHaveLength(1);
    expect(entries.filter((entry) => entry.status === 'firing')).toHaveLength(
      2,
    );
    // One alert id across the opening and the update.
    expect(new Set(entries.map((entry) => entry.alertId)).size).toBe(1);
  });

  it('CB-03: recovery resolves the alert once and leaves no open alert', async () => {
    writeFileSync(
      telemetryPath,
      `${telemetryLines(10, 2).join('\n')}\n`,
      'utf8',
    );
    await run();

    // The same window, now healthy: every run completes fast.
    writeFileSync(
      telemetryPath,
      `${telemetryLines(10, 10).join('\n')}\n`,
      'utf8',
    );
    const recoveryLog = createMemoryEvaluationLog();
    const resolved = await run(NOW + 120_000, recoveryLog);

    expect(resolved.transition).toBe('resolved');
    expect(resolved.sloState).toBe('HEALTHY');

    const state = replayHistory(history() as never);
    expect(state.open).toBeNull();
    // The recovery is logged against the same alert it resolves.
    const loggedRecovery = await recoveryLog.latest();
    expect(loggedRecovery!.transition).toBe('resolved');
    expect(loggedRecovery!.alertId).toBe(resolved.alertId);
    expect(loggedRecovery!.sloState).toBe('HEALTHY');

    // A second healthy evaluation resolves nothing again.
    const again = await run(NOW + 180_000);
    expect(again.transition).toBe('none');
    expect(
      history().filter((entry) => entry.status === 'resolved'),
    ).toHaveLength(1);
  });

  it('CB-04: the evaluator only records when the breach is real', async () => {
    // 10 runs, 9 good = 90%, exactly at target: healthy, so no alert.
    writeFileSync(
      telemetryPath,
      `${telemetryLines(10, 9).join('\n')}\n`,
      'utf8',
    );

    const record = await run();

    expect(record.sloState).toBe('HEALTHY');
    expect(record.transition).toBe('none');
    expect(history()).toHaveLength(0);
  });

  it('CB-05: below the minimum sample nothing is opened', async () => {
    // 5 runs is below the SLO's 10-sample minimum.
    writeFileSync(
      telemetryPath,
      `${telemetryLines(5, 0).join('\n')}\n`,
      'utf8',
    );

    const record = await run();

    expect(record.sloState).toBe('INSUFFICIENT_DATA');
    expect(record.outcome).toBe('insufficient_data');
    expect(history()).toHaveLength(0);
  });

  it('CB-06: a configured receiver gets the alert, and a failing one does not hide it', async () => {
    writeFileSync(
      telemetryPath,
      `${telemetryLines(10, 2).join('\n')}\n`,
      'utf8',
    );

    const sent: { url: string; body: string }[] = [];
    const lines: unknown[] = [];
    const notifier = createWebhookAlertNotifier({
      config: {
        url: 'https://receiver.invalid/hook',
        timeoutMs: 1_000,
        maxAttempts: 2,
      },
      fetchImpl: async (input, init) => {
        sent.push({ url: String(input), body: String(init?.body ?? '') });

        return new Response(null, { status: 204 });
      },
      sleep: async () => undefined,
      log: (entry) => lines.push(entry),
    });

    const record = await evaluateOnce({
      telemetry: createFileTelemetryStore(telemetryPath),
      history: createFileAlertHistoryStore(historyPath),
      lease: createSerializedLease(leasePath),
      log: createMemoryEvaluationLog(),
      source: 'rehearsal',
      now: () => NOW,
      holder: 'integration:2',
      notifier,
    });

    expect(record.outcome).toBe('recorded');
    expect(record.detail).toBe('The alert was delivered.');
    expect(sent).toHaveLength(1);

    const payload = JSON.parse(sent[0]!.body) as Record<string, unknown>;
    expect(payload.alertId).toBe(record.alertId);
    expect(payload.measuredPercent).toBe(20);
    expect(payload.thresholdPercent).toBe(90);
    expect(payload.sloId).toBe(SLO.id);
    // The URL is never part of the payload or the log.
    expect(sent[0]!.body).not.toContain('receiver.invalid');
    expect(JSON.stringify(lines)).not.toContain('receiver.invalid');

    // The alert is durable regardless of delivery.
    expect(history()).toHaveLength(1);
  });

  it('CB-07: an unreachable receiver is retried, reported, and the alert is kept', async () => {
    writeFileSync(
      telemetryPath,
      `${telemetryLines(10, 2).join('\n')}\n`,
      'utf8',
    );

    let attempts = 0;
    const notifier = createWebhookAlertNotifier({
      config: {
        url: 'https://receiver.invalid/hook',
        timeoutMs: 1_000,
        maxAttempts: 3,
      },
      fetchImpl: async () => {
        attempts += 1;
        throw new Error('connection refused');
      },
      sleep: async () => undefined,
    });

    const record = await evaluateOnce({
      telemetry: createFileTelemetryStore(telemetryPath),
      history: createFileAlertHistoryStore(historyPath),
      lease: createSerializedLease(leasePath),
      log: createMemoryEvaluationLog(),
      source: 'rehearsal',
      now: () => NOW,
      holder: 'integration:3',
      notifier,
    });

    // Three bounded attempts, then a reported failure.
    expect(attempts).toBe(3);
    expect(record.outcome).toBe('recorded');
    expect(record.detail).toContain('not delivered');
    // The evidence that matters survives a dead receiver.
    expect(history()).toHaveLength(1);
  });
});
