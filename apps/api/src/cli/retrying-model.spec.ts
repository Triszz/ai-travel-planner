import { describe, expect, it } from 'vitest';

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
});
