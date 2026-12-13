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
 * Only `RATE_LIMITED` is retried. Any other error is returned immediately, so
 * a real provider failure is never hidden behind a retry loop.
 */
export interface RetryingModelOptions {
  readonly inner: ModelProvider;
  /** How many extra attempts after the first one. */
  readonly retries?: number;
  /** The first wait; each further attempt doubles it. */
  readonly baseDelayMs?: number;
  /** Injected so a test never sleeps. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly onRetry?: (attempt: number, delayMs: number) => void;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function isRateLimited(response: ModelResponse): boolean {
  return response.kind === 'error' && response.message.includes('RATE_LIMITED');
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
        const response = await options.inner.complete(request);

        if (!isRateLimited(response) || attempt >= retries) {
          return response;
        }

        const delayMs = baseDelayMs * 2 ** attempt;

        attempt += 1;
        options.onRetry?.(attempt, delayMs);
        await sleep(delayMs);
      }
    },
  };
}
