import { describe, expect, it, vi } from 'vitest';

import type {
  ModelProvider,
  ModelResponse,
} from '../agent/port/model-provider.js';
import { retryingModel } from './retrying-model.js';

function scripted(script: ModelResponse[]): {
  provider: ModelProvider;
  calls: () => number;
} {
  let index = 0;

  return {
    calls: () => index,
    provider: {
      id: 'fake:retry',
      complete: async () => {
        const next = script[index] ?? { kind: 'final', content: '{}' };

        index += 1;

        return next;
      },
    },
  };
}

const request = {
  system: 's',
  messages: [{ role: 'user' as const, content: 'u' }],
  tools: [],
  timeoutMs: 1000,
};

describe('retrying model', () => {
  it('RM-01: a rate-limited answer is retried and the next answer is returned', async () => {
    const waits: number[] = [];
    const inner = scripted([
      {
        kind: 'error',
        message: 'The Gemini request failed (RATE_LIMITED, status 429).',
      },
      { kind: 'final', content: '{"days":[]}' },
    ]);
    const model = retryingModel({
      inner: inner.provider,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });

    const response = await model.complete(request);

    expect(response).toEqual({ kind: 'final', content: '{"days":[]}' });
    expect(waits).toEqual([5000]);
    expect(inner.calls()).toBe(2);
  });

  it('RM-02: the wait doubles on each further attempt', async () => {
    const waits: number[] = [];
    const inner = scripted([
      { kind: 'error', message: 'RATE_LIMITED' },
      { kind: 'error', message: 'RATE_LIMITED' },
      { kind: 'error', message: 'RATE_LIMITED' },
      { kind: 'final', content: '{}' },
    ]);
    const model = retryingModel({
      inner: inner.provider,
      baseDelayMs: 100,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });

    await model.complete(request);

    expect(waits).toEqual([100, 200, 400]);
  });

  it('RM-03: any other error is returned at once, never retried', async () => {
    const inner = scripted([
      {
        kind: 'error',
        message: 'The Gemini request failed (UNAUTHENTICATED).',
      },
      { kind: 'final', content: '{}' },
    ]);
    const model = retryingModel({
      inner: inner.provider,
      sleep: async () => undefined,
    });

    expect(await model.complete(request)).toMatchObject({
      kind: 'error',
    });
    expect(inner.calls()).toBe(1);
  });

  it('RM-04: retries are bounded', async () => {
    const inner = scripted(
      Array.from({ length: 10 }, () => ({
        kind: 'error' as const,
        message: 'RATE_LIMITED',
      })),
    );
    const model = retryingModel({
      inner: inner.provider,
      retries: 2,
      sleep: async () => undefined,
    });

    expect(await model.complete(request)).toMatchObject({ kind: 'error' });
    expect(inner.calls()).toBe(3);
  });

  it('RM-05: a successful call is not retried', async () => {
    const inner = scripted([{ kind: 'final', content: '{"days":[]}' }]);
    const model = retryingModel({
      inner: inner.provider,
      sleep: async () => undefined,
    });

    await model.complete(request);

    expect(inner.calls()).toBe(1);
  });

  it('RM-06: an already-cancelled run sends no request at all', async () => {
    const inner = scripted([{ kind: 'final', content: '{}' }]);
    const controller = new AbortController();

    controller.abort();

    const model = retryingModel({
      inner: inner.provider,
      sleep: async () => undefined,
    });

    const response = await model.complete({
      ...request,
      signal: controller.signal,
    });

    expect(response).toEqual({ kind: 'cancelled' });
    expect(inner.calls()).toBe(0);
  });

  it('RM-07: cancellation during the retry delay stops the delay and the next request', async () => {
    const controller = new AbortController();
    const waits: number[] = [];
    const inner = scripted([
      { kind: 'error', message: 'RATE_LIMITED' },
      { kind: 'final', content: '{}' },
    ]);
    const model = retryingModel({
      inner: inner.provider,
      sleep: async (ms, signal) => {
        waits.push(ms);
        // A fake delay that observes the signal exactly as the real one does.
        controller.abort();
        expect(signal?.aborted).toBe(true);
      },
    });

    const response = await model.complete({
      ...request,
      signal: controller.signal,
    });

    expect(response).toEqual({ kind: 'cancelled' });
    expect(waits).toEqual([5000]);
    // The second scripted answer is never requested.
    expect(inner.calls()).toBe(1);
  });

  it('RM-08: a rate-limited answer that arrives after cancellation is not retried', async () => {
    const controller = new AbortController();
    const waits: number[] = [];
    const inner: ModelProvider = {
      id: 'late-429',
      complete: async () => {
        controller.abort();

        return { kind: 'error', message: 'RATE_LIMITED' };
      },
    };
    const model = retryingModel({
      inner,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });

    const response = await model.complete({
      ...request,
      signal: controller.signal,
    });

    expect(response).toEqual({ kind: 'cancelled' });
    expect(waits).toEqual([]);
  });

  it('RM-09: the default delay ends early on abort and clears its timer', async () => {
    vi.useFakeTimers();

    try {
      const controller = new AbortController();
      const inner = scripted([
        { kind: 'error', message: 'RATE_LIMITED' },
        { kind: 'final', content: '{}' },
      ]);
      const model = retryingModel({
        inner: inner.provider,
        baseDelayMs: 60_000,
      });

      const pending = model.complete({
        ...request,
        signal: controller.signal,
      });

      // Let the first request answer and the 60-second delay start.
      await vi.advanceTimersByTimeAsync(0);

      controller.abort();

      // No 60-second wait: the abort resolves the delay at once.
      await vi.advanceTimersByTimeAsync(0);

      expect(await pending).toEqual({ kind: 'cancelled' });
      expect(inner.calls()).toBe(1);
      // The delay timer is gone, so nothing else is waiting to fire.
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('RM-10: a cancelled run is not reported as a provider error', async () => {
    const controller = new AbortController();
    const inner = scripted([
      { kind: 'error', message: 'RATE_LIMITED' },
      { kind: 'final', content: '{}' },
    ]);
    const model = retryingModel({
      inner: inner.provider,
      sleep: async () => {
        controller.abort();
      },
    });

    const response = await model.complete({
      ...request,
      signal: controller.signal,
    });

    expect(response.kind).toBe('cancelled');
    expect(response.kind).not.toBe('error');
  });

  it('RM-11: one transient UNAVAILABLE (503) is retried and the next answer is returned', async () => {
    const waits: number[] = [];
    const inner = scripted([
      {
        kind: 'error',
        message: 'The Gemini request failed (UNAVAILABLE, status 503).',
      },
      { kind: 'final', content: '{"days":[]}' },
    ]);
    const model = retryingModel({
      inner: inner.provider,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });

    const response = await model.complete(request);

    expect(response).toEqual({ kind: 'final', content: '{"days":[]}' });
    expect(waits).toEqual([5000]);
    expect(inner.calls()).toBe(2);
  });

  it('RM-12: repeated UNAVAILABLE answers exhaust the retry budget and the last error is returned', async () => {
    const unavailable: ModelResponse = {
      kind: 'error',
      message: 'The Gemini request failed (UNAVAILABLE, status 503).',
    };
    const inner = scripted([
      unavailable,
      unavailable,
      unavailable,
      unavailable,
    ]);
    const waits: number[] = [];
    const model = retryingModel({
      inner: inner.provider,
      retries: 2,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });

    const response = await model.complete(request);

    expect(response).toEqual(unavailable);
    // One initial attempt plus exactly `retries` more, never more.
    expect(inner.calls()).toBe(3);
    expect(waits).toEqual([5000, 10000]);
  });

  it('RM-13: a retry is not sent when the run is cancelled during the wait', async () => {
    const controller = new AbortController();
    const inner = scripted([
      {
        kind: 'error',
        message: 'The Gemini request failed (UNAVAILABLE, status 503).',
      },
      { kind: 'final', content: '{}' },
    ]);
    const model = retryingModel({
      inner: inner.provider,
      sleep: async () => {
        controller.abort();
      },
    });

    const response = await model.complete({
      ...request,
      signal: controller.signal,
    });

    expect(response.kind).toBe('cancelled');
    // The deadline won: the second answer was never asked for.
    expect(inner.calls()).toBe(1);
  });

  it('RM-14: a non-transient error is not retried', async () => {
    const inner = scripted([
      {
        kind: 'error',
        message: 'The Gemini request failed (UNAUTHENTICATED, status 401).',
      },
      { kind: 'final', content: '{}' },
    ]);
    let sleeps = 0;
    const model = retryingModel({
      inner: inner.provider,
      sleep: async () => {
        sleeps += 1;
      },
    });

    const response = await model.complete(request);

    expect(response.kind).toBe('error');
    expect(inner.calls()).toBe(1);
    expect(sleeps).toBe(0);
  });

  it('RM-15: the retry reason is reported, so a 503 is not logged as a rate limit', async () => {
    const reasons: string[] = [];
    const inner = scripted([
      {
        kind: 'error',
        message: 'The Gemini request failed (UNAVAILABLE, status 503).',
      },
      { kind: 'final', content: '{}' },
    ]);
    const model = retryingModel({
      inner: inner.provider,
      sleep: async () => undefined,
      onRetry: (_attempt, _delayMs, reason) => reasons.push(reason),
    });

    await model.complete(request);

    expect(reasons).toEqual([
      'The Gemini request failed (UNAVAILABLE, status 503).',
    ]);
  });
});
