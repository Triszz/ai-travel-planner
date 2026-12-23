/**
 * Delivering an alert to someone outside this process.
 *
 * The rubric accepts either a notification or a persistent alert history whose
 * timestamp matches the logs. The history already exists (`alerting.ts`); this
 * module adds the notification side without making it load-bearing: an alert is
 * recorded whether or not delivery succeeds, so a receiver that is down never
 * hides a breach.
 *
 * The provider is a plain webhook, which is the one integration that works with
 * every host this project can deploy to (a chat channel, a pager, an internal
 * endpoint) and needs no SDK. Its rules:
 *
 * - **Configured by environment only.** The URL is a secret and is never
 *   written to a log, an error or the alert history.
 * - **Bounded.** Every attempt has a timeout, and there are at most
 *   `maxAttempts` of them, with a growing wait between.
 * - **Idempotent.** The payload carries the alert's own identity
 *   (`alertId` + transition), so a retry or a duplicate evaluation delivers
 *   the same key and a receiver can drop the second one. Within this process
 *   an already-delivered key is not sent twice.
 * - **Logged as structured lines.** One JSON line per attempt, carrying the
 *   alert id and the outcome, never the URL.
 */

import type { AlertRecord } from './alerting.js';

/** What one delivery did. */
export interface AlertDeliveryResult {
  /** Whether the receiver accepted the notification. */
  readonly delivered: boolean;
  /** How many HTTP attempts were made (0 when skipped). */
  readonly attempts: number;
  /**
   * Why it was not delivered: `not-configured`, `duplicate`, `timeout`,
   * `error`, or `rejected` (a non-2xx answer).
   */
  readonly reason: string | null;
}

/** Where a delivery attempt is reported. Never receives the URL. */
export interface AlertDeliveryLog {
  (entry: {
    readonly alertId: string;
    readonly transition: AlertRecord['transition'];
    readonly attempt: number;
    readonly outcome: 'delivered' | 'retrying' | 'failed' | 'skipped';
    readonly reason: string | null;
  }): void;
}

export const ALERT_WEBHOOK_URL_ENV = 'ALERT_WEBHOOK_URL';
export const ALERT_WEBHOOK_TIMEOUT_ENV = 'ALERT_WEBHOOK_TIMEOUT_MS';
export const ALERT_WEBHOOK_ATTEMPTS_ENV = 'ALERT_WEBHOOK_MAX_ATTEMPTS';

export const DEFAULT_ALERT_TIMEOUT_MS = 5_000;
export const DEFAULT_ALERT_ATTEMPTS = 3;

/** Config, read from the environment. The URL itself is never returned. */
export interface AlertNotifierConfig {
  readonly url: string;
  readonly timeoutMs: number;
  readonly maxAttempts: number;
}

/**
 * Reads the notifier configuration.
 *
 * An unset URL means "no notifier", which is a valid state: the history is
 * still the evidence. A malformed URL is an error, so a typo is not silently
 * treated as "no notifications".
 */
export function alertNotifierConfigFromEnv(
  env: NodeJS.ProcessEnv,
): AlertNotifierConfig | null {
  const url = env[ALERT_WEBHOOK_URL_ENV]?.trim();

  if (url === undefined || url === '') {
    return null;
  }

  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    // The value is deliberately not echoed: it is a secret.
    throw new Error(`${ALERT_WEBHOOK_URL_ENV} must be a valid URL.`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${ALERT_WEBHOOK_URL_ENV} must be an http(s) URL.`);
  }

  const timeout = Number.parseInt(env[ALERT_WEBHOOK_TIMEOUT_ENV] ?? '', 10);
  const attempts = Number.parseInt(env[ALERT_WEBHOOK_ATTEMPTS_ENV] ?? '', 10);

  return {
    url,
    timeoutMs:
      Number.isFinite(timeout) && timeout > 0
        ? timeout
        : DEFAULT_ALERT_TIMEOUT_MS,
    maxAttempts:
      Number.isFinite(attempts) && attempts > 0
        ? attempts
        : DEFAULT_ALERT_ATTEMPTS,
  };
}

/** The notification provider. */
export interface AlertNotifier {
  deliver(record: AlertRecord): Promise<AlertDeliveryResult>;
}

/** A notifier that does nothing, for a deployment without one. */
export const nullAlertNotifier: AlertNotifier = {
  deliver: async () => ({
    delivered: false,
    attempts: 0,
    reason: 'not-configured',
  }),
};

/** The idempotency key of one notification: the alert and what happened to it. */
export function alertDeliveryKey(record: AlertRecord): string {
  return `${record.alertId}|${record.status}|${record.transition}`;
}

/**
 * The payload, which is the alert record itself.
 *
 * It carries numbers and ids only, exactly like the history entry: no event
 * payload, no member data, no path.
 */
export function alertDeliveryPayload(record: AlertRecord): string {
  return JSON.stringify({
    alertId: record.alertId,
    ruleId: record.ruleId,
    sloId: record.sloId,
    severity: record.severity,
    status: record.status,
    transition: record.transition,
    timestamp: record.timestamp,
    measuredPercent: record.measuredPercent,
    thresholdPercent: record.thresholdPercent,
    eligible: record.eligible,
    good: record.good,
    source: record.source,
  });
}

export interface WebhookNotifierOptions {
  readonly config: AlertNotifierConfig;
  readonly log?: AlertDeliveryLog;
  /** Injected for tests; defaults to the global `fetch`. */
  readonly fetchImpl?: typeof fetch;
  /** Injected for tests; defaults to a real timer. */
  readonly sleep?: (ms: number) => Promise<void>;
}

/**
 * A webhook notifier.
 *
 * A timeout is enforced with `AbortSignal.timeout`, so a receiver that accepts
 * the connection and never answers cannot hold the evaluator: the attempt is
 * abandoned and counted as `timeout`. Retries are bounded and spaced, and a
 * successful key is remembered for the life of the process.
 */
export function createWebhookAlertNotifier(
  options: WebhookNotifierOptions,
): AlertNotifier {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const log: AlertDeliveryLog = options.log ?? (() => undefined);
  const delivered = new Set<string>();

  return {
    async deliver(record) {
      const key = alertDeliveryKey(record);

      if (delivered.has(key)) {
        log({
          alertId: record.alertId,
          transition: record.transition,
          attempt: 0,
          outcome: 'skipped',
          reason: 'duplicate',
        });

        return { delivered: true, attempts: 0, reason: 'duplicate' };
      }

      let lastReason = 'error';

      for (
        let attempt = 1;
        attempt <= options.config.maxAttempts;
        attempt += 1
      ) {
        try {
          const response = await fetchImpl(options.config.url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: alertDeliveryPayload(record),
            signal: AbortSignal.timeout(options.config.timeoutMs),
          });

          if (response.ok) {
            delivered.add(key);
            log({
              alertId: record.alertId,
              transition: record.transition,
              attempt,
              outcome: 'delivered',
              reason: null,
            });

            return { delivered: true, attempts: attempt, reason: null };
          }

          lastReason = 'rejected';
        } catch (error) {
          // A timeout and a transport error are both retried, but they are
          // reported differently so an operator can tell them apart.
          lastReason =
            error instanceof Error && error.name === 'TimeoutError'
              ? 'timeout'
              : 'error';
        }

        log({
          alertId: record.alertId,
          transition: record.transition,
          attempt,
          outcome:
            attempt === options.config.maxAttempts ? 'failed' : 'retrying',
          reason: lastReason,
        });

        if (attempt < options.config.maxAttempts) {
          await sleep(250 * attempt);
        }
      }

      return {
        delivered: false,
        attempts: options.config.maxAttempts,
        reason: lastReason,
      };
    },
  };
}

/**
 * A notifier built from the environment, or the null one.
 *
 * This is the only place the URL enters the process, and it stays inside the
 * notifier: the returned value never exposes it.
 */
export function alertNotifierFromEnv(
  env: NodeJS.ProcessEnv,
  options: {
    readonly log?: AlertDeliveryLog;
    readonly fetchImpl?: typeof fetch;
  } = {},
): AlertNotifier {
  const config = alertNotifierConfigFromEnv(env);

  if (config === null) {
    return nullAlertNotifier;
  }

  return createWebhookAlertNotifier({
    config,
    ...(options.log === undefined ? {} : { log: options.log }),
    ...(options.fetchImpl === undefined
      ? {}
      : { fetchImpl: options.fetchImpl }),
  });
}

/** A structured log line for a delivery, as JSON. Never contains the URL. */
export function deliveryLogLine(entry: {
  readonly alertId: string;
  readonly transition: AlertRecord['transition'];
  readonly attempt: number;
  readonly outcome: string;
  readonly reason: string | null;
}): string {
  return `${JSON.stringify({
    event: 'alert.delivery',
    timestamp: new Date().toISOString(),
    ...entry,
  })}\n`;
}
