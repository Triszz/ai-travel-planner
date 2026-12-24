import { describe, expect, it } from 'vitest';

import {
  ALERT_WEBHOOK_URL_ENV,
  alertDeliveryKey,
  alertDeliveryPayload,
  alertNotifierConfigFromEnv,
  alertNotifierFromEnv,
  createWebhookAlertNotifier,
  deliveryLogLine,
} from './notifier.js';
import type { AlertRecord } from './alerting.js';

/**
 * N-01..N-n: the notification provider's rules.
 *
 * The cases that matter are the failure ones: a receiver that is down, slow or
 * misconfigured must never turn a recorded alert into a lost one, and the URL
 * must never appear in a log or a payload.
 */

const SECRET_URL = 'https://hooks.example.invalid/T000/B000/secret-token';

const record: AlertRecord = {
  alertId: 'ALERT-SLO-PLAN-LATENCY:2026-12-22T00:00:00.000Z',
  ruleId: 'ALERT-SLO-PLAN-LATENCY',
  severity: 'warning',
  status: 'firing',
  timestamp: '2026-12-22T00:00:00.000Z',
  sloId: 'SLO-PLAN-LATENCY-24H',
  measuredPercent: 20,
  thresholdPercent: 90,
  eligible: 10,
  good: 2,
  windowStart: '2026-12-21T00:00:00.000Z',
  windowEnd: '2026-12-22T00:00:00.000Z',
  source: 'rehearsal',
  transition: 'opened',
  worstPercent: 20,
  evaluations: 1,
};

function notifier(
  overrides: Partial<Parameters<typeof createWebhookAlertNotifier>[0]> = {},
) {
  return createWebhookAlertNotifier({
    config: { url: SECRET_URL, timeoutMs: 1000, maxAttempts: 3 },
    fetchImpl: async () => new Response(null, { status: 204 }),
    sleep: async () => undefined,
    ...overrides,
  });
}

describe('alert notifier', () => {
  it('N-01: an unset URL means no notifier, not an error', () => {
    expect(alertNotifierConfigFromEnv({})).toBeNull();
    expect(
      alertNotifierConfigFromEnv({ [ALERT_WEBHOOK_URL_ENV]: '  ' }),
    ).toBeNull();
  });

  it('N-02: a malformed URL is an error that does not echo the value', () => {
    expect(() =>
      alertNotifierConfigFromEnv({ [ALERT_WEBHOOK_URL_ENV]: 'not-a-url' }),
    ).toThrow(/must be a valid URL/);

    try {
      alertNotifierConfigFromEnv({
        [ALERT_WEBHOOK_URL_ENV]: 'ftp://secret.example',
      });
    } catch (error) {
      expect(String(error)).not.toContain('secret.example');
    }
  });

  it('N-03: the timeout and attempts default and are overridable', () => {
    const defaults = alertNotifierConfigFromEnv({
      [ALERT_WEBHOOK_URL_ENV]: SECRET_URL,
    });
    expect(defaults).toMatchObject({ timeoutMs: 5000, maxAttempts: 3 });

    const explicit = alertNotifierConfigFromEnv({
      [ALERT_WEBHOOK_URL_ENV]: SECRET_URL,
      ALERT_WEBHOOK_TIMEOUT_MS: '250',
      ALERT_WEBHOOK_MAX_ATTEMPTS: '1',
    });
    expect(explicit).toMatchObject({ timeoutMs: 250, maxAttempts: 1 });
  });

  it('N-04: the null notifier reports that nothing is configured', async () => {
    const result = await alertNotifierFromEnv({}).deliver(record);
    expect(result).toEqual({
      delivered: false,
      attempts: 0,
      reason: 'not-configured',
    });
  });

  it('N-05: a success delivers once and is not repeated for the same key', async () => {
    let calls = 0;
    const webhook = notifier({
      fetchImpl: async () => {
        calls += 1;

        return new Response(null, { status: 200 });
      },
    });

    expect((await webhook.deliver(record)).delivered).toBe(true);
    const second = await webhook.deliver(record);

    expect(calls).toBe(1);
    expect(second.reason).toBe('duplicate');
    // A different transition is a different notification.
    expect(alertDeliveryKey({ ...record, transition: 'resolved' })).not.toBe(
      alertDeliveryKey(record),
    );
  });

  it('N-06: a transport error is retried, bounded', async () => {
    let calls = 0;
    const result = await notifier({
      fetchImpl: async () => {
        calls += 1;
        throw new Error('connection refused');
      },
    }).deliver(record);

    expect(calls).toBe(3);
    expect(result).toEqual({ delivered: false, attempts: 3, reason: 'error' });
  });

  it('N-07: a timeout is retried and reported as a timeout', async () => {
    let calls = 0;
    const result = await notifier({
      fetchImpl: async () => {
        calls += 1;
        throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
      },
    }).deliver(record);

    expect(calls).toBe(3);
    expect(result.reason).toBe('timeout');
  });

  it('N-08: a non-2xx answer is a rejection, and a later success still delivers', async () => {
    let calls = 0;
    const result = await notifier({
      fetchImpl: async () => {
        calls += 1;

        return new Response(null, { status: calls === 1 ? 500 : 200 });
      },
    }).deliver(record);

    expect(calls).toBe(2);
    expect(result).toMatchObject({ delivered: true, attempts: 2 });
  });

  it('N-09: a permanent rejection is reported after the last attempt', async () => {
    const result = await notifier({
      fetchImpl: async () => new Response(null, { status: 500 }),
    }).deliver(record);

    expect(result).toEqual({
      delivered: false,
      attempts: 3,
      reason: 'rejected',
    });
  });

  it('N-10: each attempt is logged with the alert id and never the URL', async () => {
    const lines: unknown[] = [];
    await notifier({
      log: (entry) => lines.push(entry),
      fetchImpl: async () => {
        throw new Error('down');
      },
    }).deliver(record);

    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({
      alertId: record.alertId,
      attempt: 1,
      outcome: 'retrying',
    });
    expect(lines.at(-1)).toMatchObject({ attempt: 3, outcome: 'failed' });
    expect(JSON.stringify(lines)).not.toContain('hooks.example.invalid');
  });

  it('N-11: the payload carries the alert identity and numbers, no URL', () => {
    const payload = JSON.parse(alertDeliveryPayload(record)) as Record<
      string,
      unknown
    >;

    expect(payload).toMatchObject({
      alertId: record.alertId,
      ruleId: record.ruleId,
      sloId: record.sloId,
      measuredPercent: 20,
      thresholdPercent: 90,
      transition: 'opened',
    });
    expect(alertDeliveryPayload(record)).not.toContain('hooks.example.invalid');
  });

  it('N-12: a delivery log line is one JSON object', () => {
    const line = deliveryLogLine({
      alertId: record.alertId,
      transition: 'opened',
      attempt: 1,
      outcome: 'delivered',
      reason: null,
    });

    expect(line.endsWith('\n')).toBe(true);
    expect(JSON.parse(line)).toMatchObject({
      event: 'alert.delivery',
      alertId: record.alertId,
      outcome: 'delivered',
    });
  });
});
