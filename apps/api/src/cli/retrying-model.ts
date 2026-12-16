import type {
  ModelProvider,
  ModelRequest,
  ModelResponse,
} from '../agent/port/model-provider.js';

/**
 * A rate-limit tolerant model provider for long CLI runs.
 *
 * The free tier answers a burst with HTTP 429, and a run of twelve requests is
 * exactly such a burst. A `RATE_LIMITED` answer is not a planning failure: the
 * model never saw the request, so retrying the same call cannot change the
 * plan, and the tool log (which records tool calls, not model calls) is
 * unaffected.
 *
 * Only explicitly classified transient errors are retried: `RATE_LIMITED`
 * (HTTP 429) and `UNAVAILABLE` (HTTP 5xx, e.g. a 503). Any other error is
 * returned immediately, so a real provider failure (a bad key, a malformed
 * request) is never hidden behind a retry loop.
 *
 * An `UNAVAILABLE` retry is safe for the same reason a rate-limit one is: the
 * model never produced an answer, so nothing is replayed and no tool call is
 * duplicated. The retry count and backoff are bounded, and the run's signal is
 * observed between attempts, so a retry never outlives the 90-second deadline:
 * once the loop aborts the run, the pending wait ends and no request is sent.
 *
 * The retry loop observes the run's cancellation (`request.signal`), not just
 * an outer race: once the run is over, a pending delay is cut short and no
 * further request is sent. A cancellation is reported as `cancelled`, never
 * as an ordinary provider error, so the loop ends the run as a timeout rather
 * than treating it as a failure to repair.
 */
export interface RetryingModelOptions {
  readonly inner: ModelProvider;
  /** How many extra attempts after the first one. */
  readonly retries?: number;
  /** The first wait; each further attempt doubles it. */
  readonly baseDelayMs?: number;
  /**
   * Injected so a test never sleeps.
   *
   * It receives the signal, so a fake delay can resolve early on abort
   * exactly as the default one does.
   */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly onRetry?: (attempt: number, delayMs: number, reason: string) => void;
}

/**
 * Waits `ms`, or less if the signal aborts first.
 *
 * The timer and the listener are both released on either path, so a finished
 * run leaves nothing behind.
 */
const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();

      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
      }

      signal?.removeEventListener('abort', done);
      resolve();
    };

    timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });

/**
 * Whether a provider answer is a transient failure worth one more attempt.
 *
 * The classification comes from the provider adapter, which puts exactly one
 * code in the message (`The Gemini request failed (UNAVAILABLE, status 503).`).
 * Matching is on that code, never on a status number the adapter might not
 * have, and never on free text.
 */
const RETRYABLE_CODES = ['RATE_LIMITED', 'UNAVAILABLE'] as const;

/** The provider's message when it is a transient failure, else null. */
function transientReason(response: ModelResponse): string | null {
  if (response.kind !== 'error') {
    return null;
  }

  return RETRYABLE_CODES.some((code) => response.message.includes(code))
    ? response.message
    : null;
}

export function retryingModel(options: RetryingModelOptions): ModelProvider {
  const retries = options.retries ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 5_000;
  const sleep = options.sleep ?? defaultSleep;

  return {
    id: options.inner.id,
    complete: async (request: ModelRequest): Promise<ModelResponse> => {
      let attempt = 0;

      for (;;) {
        // Checked before every attempt, including the first: a run that is
        // already over must not send another request.
        if (request.signal?.aborted) {
          return { kind: 'cancelled' };
        }

        const response = await options.inner.complete(request);
        const reason = transientReason(response);

        if (reason === null || attempt >= retries) {
          return response;
        }

        // A transient failure that arrives after cancellation is not a
        // reason to wait or to retry.
        if (request.signal?.aborted) {
          return { kind: 'cancelled' };
        }

        const delayMs = baseDelayMs * 2 ** attempt;

        attempt += 1;
        options.onRetry?.(attempt, delayMs, reason);
        await sleep(delayMs, request.signal);
      }
    },
  };
}
