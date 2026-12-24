import { describe, expect, it } from 'vitest';

import { ToolRegistry } from '../tools/registry.js';
import { getWeatherTool } from '../tools/get-weather.tool.js';
import { buildWeather } from '../domain/weather.js';
import type { ModelRequest } from './model-provider.js';
import {
  DEFAULT_GEMINI_MODEL,
  geminiConfigFromEnv,
  GeminiModelProvider,
  MissingGeminiApiKeyError,
  redactSecret,
  type GeminiClientPort,
  type GeminiGenerateParams,
  type GeminiGenerateResult,
} from './gemini-model-provider.js';

const weather = buildWeather({
  days: { '2026-12-14': { holiday: null, rain: Array(24).fill(0) } },
});

function registry(): ToolRegistry {
  const r = new ToolRegistry();

  if (!weather) {
    throw new Error('fixture must build');
  }

  r.register(getWeatherTool(async () => weather));

  return r;
}

/** A scripted stand-in for the SDK client: no network, no key needed. */
function fakeClient(script: GeminiGenerateResult[]) {
  const calls: GeminiGenerateParams[] = [];

  return {
    calls,
    client: {
      models: {
        generateContent: async (params: GeminiGenerateParams) => {
          calls.push(params);

          const next = script.shift();

          if (!next) {
            throw new Error('script exhausted');
          }

          return next;
        },
      },
    } satisfies GeminiClientPort,
  };
}

function request(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    system: 'You plan trips.',
    messages: [{ role: 'user', content: 'Plan a day' }],
    tools: registry()
      .metadata()
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        argumentSchema: Object.fromEntries(
          Object.entries(tool.arguments).flatMap(([key, rule]) =>
            rule === undefined
              ? []
              : [
                  [
                    key,
                    {
                      kind: rule.kind,
                      required: rule.required,
                      ...('min' in rule && rule.min !== undefined
                        ? { min: rule.min }
                        : {}),
                      ...('max' in rule && rule.max !== undefined
                        ? { max: rule.max }
                        : {}),
                      ...('values' in rule && rule.values !== undefined
                        ? { values: rule.values }
                        : {}),
                    },
                  ],
                ],
          ),
        ),
      })),
    timeoutMs: 90_000,
    ...overrides,
  };
}

describe('GeminiModelProvider', () => {
  it('GM-01: a text response becomes a final ModelResponse', async () => {
    const { client } = fakeClient([
      {
        candidates: [{ content: { parts: [{ text: 'Here is your plan.' }] } }],
      },
    ]);
    const provider = new GeminiModelProvider({
      client,
      model: 'gemini-3.6-flash',
    });

    expect(await provider.complete(request())).toEqual({
      kind: 'final',
      content: 'Here is your plan.',
    });
  });

  it('GM-02: a function call becomes a tool-calls ModelResponse', async () => {
    const { client } = fakeClient([
      {
        candidates: [
          {
            content: {
              parts: [
                {
                  functionCall: {
                    id: 'fc-1',
                    name: 'get_weather',
                    args: { date: '2026-12-14' },
                  },
                },
              ],
            },
          },
        ],
      },
    ]);
    const provider = new GeminiModelProvider({
      client,
      model: 'gemini-3.6-flash',
    });

    expect(await provider.complete(request())).toEqual({
      kind: 'tool-calls',
      calls: [
        { id: 'fc-1', name: 'get_weather', arguments: { date: '2026-12-14' } },
      ],
    });
  });

  it('GM-03: multiple function calls in one turn are all preserved', async () => {
    const { client } = fakeClient([
      {
        candidates: [
          {
            content: {
              parts: [
                {
                  functionCall: {
                    id: 'fc-1',
                    name: 'get_weather',
                    args: { date: '2026-12-14' },
                  },
                },
                {
                  functionCall: {
                    id: 'fc-2',
                    name: 'get_menu',
                    args: { place: 'p001' },
                  },
                },
              ],
            },
          },
        ],
      },
    ]);
    const provider = new GeminiModelProvider({
      client,
      model: 'gemini-3.6-flash',
    });

    const response = await provider.complete(request());

    expect(
      response.kind === 'tool-calls' && response.calls.map((call) => call.id),
    ).toEqual(['fc-1', 'fc-2']);
  });

  it('GM-04: a missing call id gets a deterministic adapter-level id', async () => {
    const { client } = fakeClient([
      {
        candidates: [
          {
            content: {
              parts: [{ functionCall: { name: 'get_weather', args: {} } }],
            },
          },
        ],
      },
    ]);
    const provider = new GeminiModelProvider({
      client,
      model: 'gemini-3.6-flash',
    });
    const response = await provider.complete(request());

    expect(response.kind === 'tool-calls' && response.calls[0]?.id).toBe(
      'call-0-get_weather',
    );
  });

  it('GM-05: tool results are sent back as functionResponse parts with matching ids', async () => {
    const { client, calls } = fakeClient([
      { candidates: [{ content: { parts: [{ text: 'done' }] } }] },
    ]);
    const provider = new GeminiModelProvider({
      client,
      model: 'gemini-3.6-flash',
    });

    await provider.complete(
      request({
        messages: [
          { role: 'user', content: 'Plan a day' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                id: 'fc-1',
                name: 'get_weather',
                arguments: { date: '2026-12-14' },
              },
            ],
          },
          {
            role: 'tool',
            content: '{"ok":true,"data":{"rain":0}}',
            toolCallId: 'fc-1',
            toolName: 'get_weather',
          },
        ],
      }),
    );

    const contents = calls[0]?.contents ?? [];

    expect(contents.map((content) => content.role)).toEqual([
      'user',
      'model',
      'user',
    ]);
    expect(contents[1]?.parts?.[0]?.functionCall).toMatchObject({
      id: 'fc-1',
      name: 'get_weather',
    });
    expect(contents[2]?.parts?.[0]?.functionResponse).toMatchObject({
      id: 'fc-1',
      name: 'get_weather',
    });
  });

  it('GM-06: the seven tools become function declarations from the shared metadata', async () => {
    const { client, calls } = fakeClient([
      { candidates: [{ content: { parts: [{ text: 'ok' }] } }] },
    ]);
    const provider = new GeminiModelProvider({
      client,
      model: 'gemini-3.6-flash',
    });

    await provider.complete(request());

    const declarations =
      calls[0]?.config?.tools?.[0]?.functionDeclarations ?? [];

    expect(declarations).toHaveLength(1);
    expect(declarations[0]?.name).toBe('get_weather');
    expect(declarations[0]?.parameters).toMatchObject({
      type: 'OBJECT',
      properties: {
        date: { type: 'STRING' },
        hour: { type: 'INTEGER' },
      },
      required: ['date'],
    });
  });

  it('GM-07: a malformed response is an error, never a final answer', async () => {
    const { client } = fakeClient([{ candidates: [] }]);
    const provider = new GeminiModelProvider({
      client,
      model: 'gemini-3.6-flash',
    });

    const response = await provider.complete(request());

    expect(response.kind).toBe('error');
  });

  it('GM-08: a provider exception becomes a safe error without the key', async () => {
    const client: GeminiClientPort = {
      models: {
        generateContent: async () => {
          throw new Error(
            '403 API key AIza-secret-value was rejected at https://internal',
          );
        },
      },
    };
    const provider = new GeminiModelProvider({
      client,
      model: 'gemini-3.6-flash',
      apiKey: 'AIza-secret-value',
    });

    const response = await provider.complete(request());
    const serialized = JSON.stringify(response);

    expect(response.kind).toBe('error');
    expect(serialized).not.toContain('AIza-secret-value');
    expect(serialized).not.toContain('internal');
  });

  it('GM-09: a missing key is a typed error naming the variable, never its value', () => {
    const error = new MissingGeminiApiKeyError();

    expect(error.message).toContain('GEMINI_API_KEY');
    expect(error.message).not.toMatch(/AIza/);
  });

  it('GM-16: an empty GEMINI_MODEL falls back to the default, never the empty model', () => {
    // The shipped template sets `GEMINI_MODEL=`; `??` alone kept "", so the
    // model id was `gemini:` with no price and the spend ledger refused
    // every reservation (SPEND_CAP) before any call. The default is priced.
    expect(
      geminiConfigFromEnv({ GEMINI_API_KEY: 'k', GEMINI_MODEL: '' }).model,
    ).toBe(DEFAULT_GEMINI_MODEL);
    expect(
      geminiConfigFromEnv({ GEMINI_API_KEY: 'k', GEMINI_MODEL: '  ' }).model,
    ).toBe(DEFAULT_GEMINI_MODEL);
    expect(geminiConfigFromEnv({ GEMINI_API_KEY: 'k' }).model).toBe(
      DEFAULT_GEMINI_MODEL,
    );
    expect(
      geminiConfigFromEnv({ GEMINI_API_KEY: 'k', GEMINI_MODEL: 'custom' })
        .model,
    ).toBe('custom');
  });

  it.each([
    [429, 'RATE_LIMITED'],
    [503, 'UNAVAILABLE'],
    [401, 'UNAUTHENTICATED'],
    [400, 'INVALID_REQUEST'],
  ])('GM-13: an HTTP %i failure maps to %s', async (status, expected) => {
    const client: GeminiClientPort = {
      models: {
        generateContent: async () => {
          throw Object.assign(new Error(`raw provider text for ${status}`), {
            status,
          });
        },
      },
    };
    const provider = new GeminiModelProvider({
      client,
      model: 'gemini-3.6-flash',
    });

    const response = await provider.complete(request());

    expect(response.kind).toBe('error');
    expect(response.kind === 'error' && response.message).toContain(expected);
    expect(JSON.stringify(response)).not.toContain('raw provider text');
  });

  it('GM-15: a thought signature is kept on the call and echoed back verbatim', async () => {
    // Gemini 3 attaches an opaque token to every function-call part and
    // rejects a later turn whose function calls lost it.
    const { client, calls } = fakeClient([
      {
        candidates: [
          {
            content: {
              parts: [
                {
                  functionCall: { id: 'fc-1', name: 'get_weather', args: {} },
                  thoughtSignature: 'opaque-token',
                },
              ],
            },
          },
        ],
      },
      { candidates: [{ content: { parts: [{ text: 'done' }] } }] },
    ]);
    const provider = new GeminiModelProvider({
      client,
      model: 'gemini-3.6-flash',
    });

    const first = await provider.complete(request());

    expect(first.kind === 'tool-calls' && first.calls[0]?.signature).toBe(
      'opaque-token',
    );

    await provider.complete(
      request({
        messages: [
          { role: 'user', content: 'Plan a day' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                id: 'fc-1',
                name: 'get_weather',
                arguments: {},
                signature: 'opaque-token',
              },
            ],
          },
          {
            role: 'tool',
            content: '{"ok":true}',
            toolCallId: 'fc-1',
            toolName: 'get_weather',
          },
        ],
      }),
    );

    expect(calls[1]?.contents?.[1]?.parts?.[0]?.thoughtSignature).toBe(
      'opaque-token',
    );
  });

  it('GM-14: a network failure without a status is a safe UNKNOWN error', async () => {
    const client: GeminiClientPort = {
      models: {
        generateContent: async () => {
          throw new Error('fetch failed: ECONNREFUSED 10.0.0.1:443');
        },
      },
    };
    const provider = new GeminiModelProvider({
      client,
      model: 'gemini-3.6-flash',
    });

    const response = await provider.complete(request());

    expect(response).toMatchObject({
      kind: 'error',
      message: expect.stringContaining('UNKNOWN'),
    });
    expect(JSON.stringify(response)).not.toContain('10.0.0.1');
  });

  it('GM-10: redactSecret removes a key from any string', () => {
    expect(redactSecret('failed with AIza-123', 'AIza-123')).toBe(
      'failed with [REDACTED]',
    );
    expect(redactSecret('no secret here', 'AIza-123')).toBe('no secret here');
  });

  it('GM-11: the deadline is passed to the SDK as an abort signal and timeout', async () => {
    const { client, calls } = fakeClient([
      { candidates: [{ content: { parts: [{ text: 'ok' }] } }] },
    ]);
    const provider = new GeminiModelProvider({
      client,
      model: 'gemini-3.6-flash',
    });

    await provider.complete(request({ timeoutMs: 5_000 }));

    expect(calls[0]?.config?.abortSignal).toBeInstanceOf(AbortSignal);
    expect(calls[0]?.config?.httpOptions?.timeout).toBe(5_000);
  });

  it('GM-12: the model id is used exactly as configured', async () => {
    const { client, calls } = fakeClient([
      { candidates: [{ content: { parts: [{ text: 'ok' }] } }] },
    ]);
    const provider = new GeminiModelProvider({
      client,
      model: 'gemini-3.6-flash',
    });

    await provider.complete(request());

    expect(calls[0]?.model).toBe('gemini-3.6-flash');
  });
});
