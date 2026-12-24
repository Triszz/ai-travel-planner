import { describe, expect, it } from 'vitest';

import { buildWeather } from '../domain/weather.js';
import { getWeatherTool } from '../tools/get-weather.tool.js';
import { ToolRegistry } from '../tools/registry.js';
import type { ModelRequest } from './model-provider.js';
import {
  DEFAULT_DEEPSEEK_ENDPOINT,
  DEFAULT_DEEPSEEK_MODEL,
  deepseekConfigFromEnv,
  DeepSeekModelProvider,
  MissingDeepSeekApiKeyError,
} from './deepseek-model-provider.js';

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

interface RecordedFetchCall {
  readonly url: string;
  readonly init: RequestInit;
  readonly body: Record<string, unknown>;
}

function fakeFetch(
  handler: (url: string, init: RequestInit) => Promise<Response> | Response,
): { calls: RecordedFetchCall[]; fetchImpl: typeof fetch } {
  const calls: RecordedFetchCall[] = [];

  const fetchImpl: typeof fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.toString();
    const rawBody = typeof init.body === 'string' ? init.body : '{}';
    const body = JSON.parse(rawBody) as Record<string, unknown>;

    calls.push({ url, init, body });

    return handler(url, init);
  };

  return { calls, fetchImpl };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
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

describe('DeepSeekModelProvider', () => {
  it('DS-01: a text response becomes a final ModelResponse', async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({
        choices: [
          { message: { role: 'assistant', content: 'Here is your plan.' } },
        ],
      }),
    );
    const provider = new DeepSeekModelProvider({
      apiKey: 'sk-test-key',
      fetchImpl,
    });

    expect(await provider.complete(request())).toEqual({
      kind: 'final',
      content: 'Here is your plan.',
    });
  });

  it('DS-01a: reported token usage is mapped to a final response', async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({
        choices: [
          { message: { role: 'assistant', content: 'Here is your plan.' } },
        ],
        usage: {
          prompt_tokens: 120,
          completion_tokens: 80,
          total_tokens: 200,
        },
      }),
    );
    const provider = new DeepSeekModelProvider({
      apiKey: 'sk-test-key',
      fetchImpl,
    });

    expect(await provider.complete(request())).toEqual({
      kind: 'final',
      content: 'Here is your plan.',
      usage: {
        promptTokens: 120,
        completionTokens: 80,
        totalTokens: 200,
      },
    });
  });

  it('DS-02: a single tool call becomes a tool-calls ModelResponse', async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'call_abc123',
                  type: 'function',
                  function: {
                    name: 'get_weather',
                    arguments: '{"date":"2026-12-14"}',
                  },
                },
              ],
            },
          },
        ],
      }),
    );
    const provider = new DeepSeekModelProvider({
      apiKey: 'sk-test-key',
      fetchImpl,
    });

    expect(await provider.complete(request())).toEqual({
      kind: 'tool-calls',
      calls: [
        {
          id: 'call_abc123',
          name: 'get_weather',
          arguments: { date: '2026-12-14' },
        },
      ],
    });
  });

  it('DS-02a: reported token usage is preserved with tool calls', async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'call_abc123',
                  type: 'function',
                  function: {
                    name: 'get_weather',
                    arguments: '{"date":"2026-12-14"}',
                  },
                },
              ],
            },
          },
        ],
        usage: {
          prompt_tokens: 120,
          completion_tokens: 80,
          total_tokens: 200,
        },
      }),
    );
    const provider = new DeepSeekModelProvider({
      apiKey: 'sk-test-key',
      fetchImpl,
    });

    expect(await provider.complete(request())).toEqual({
      kind: 'tool-calls',
      calls: [
        {
          id: 'call_abc123',
          name: 'get_weather',
          arguments: { date: '2026-12-14' },
        },
      ],
      usage: {
        promptTokens: 120,
        completionTokens: 80,
        totalTokens: 200,
      },
    });
  });

  it('DS-03: multiple tool calls preserve order and provider call IDs', async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'ds-call-1',
                  type: 'function',
                  function: {
                    name: 'get_weather',
                    arguments: '{"date":"2026-12-14"}',
                  },
                },
                {
                  id: 'ds-call-2',
                  type: 'function',
                  function: {
                    name: 'get_menu',
                    arguments: '{"place":"p001"}',
                  },
                },
              ],
            },
          },
        ],
      }),
    );
    const provider = new DeepSeekModelProvider({
      apiKey: 'sk-test-key',
      fetchImpl,
    });

    const response = await provider.complete(request());

    expect(response).toEqual({
      kind: 'tool-calls',
      calls: [
        {
          id: 'ds-call-1',
          name: 'get_weather',
          arguments: { date: '2026-12-14' },
        },
        {
          id: 'ds-call-2',
          name: 'get_menu',
          arguments: { place: 'p001' },
        },
      ],
    });
  });

  it('DS-04: translates user, assistant tool_calls, and tool messages across turns', async () => {
    const { calls, fetchImpl } = fakeFetch(() =>
      jsonResponse({
        choices: [{ message: { role: 'assistant', content: 'Done.' } }],
      }),
    );
    const provider = new DeepSeekModelProvider({
      apiKey: 'sk-test-key',
      fetchImpl,
    });

    await provider.complete(
      request({
        messages: [
          { role: 'user', content: 'Plan a day' },
          {
            role: 'assistant',
            content: 'Checking weather.',
            toolCalls: [
              {
                id: 'ds-call-1',
                name: 'get_weather',
                arguments: { date: '2026-12-14' },
              },
            ],
          },
          {
            role: 'tool',
            content: '{"ok":true,"data":{"rain":0}}',
            toolCallId: 'ds-call-1',
            toolName: 'get_weather',
          },
        ],
      }),
    );

    expect(calls[0]?.body.messages).toEqual([
      { role: 'system', content: 'You plan trips.' },
      { role: 'user', content: 'Plan a day' },
      {
        role: 'assistant',
        content: 'Checking weather.',
        tool_calls: [
          {
            id: 'ds-call-1',
            type: 'function',
            function: {
              name: 'get_weather',
              arguments: '{"date":"2026-12-14"}',
            },
          },
        ],
      },
      {
        role: 'tool',
        tool_call_id: 'ds-call-1',
        name: 'get_weather',
        content: '{"ok":true,"data":{"rain":0}}',
      },
    ]);
  });

  it('DS-05: converts ToolDefinitionForModel to DeepSeek function-tool schema', async () => {
    const { calls, fetchImpl } = fakeFetch(() =>
      jsonResponse({
        choices: [{ message: { role: 'assistant', content: 'ok' } }],
      }),
    );
    const provider = new DeepSeekModelProvider({
      apiKey: 'sk-test-key',
      fetchImpl,
    });

    await provider.complete(
      request({
        tools: [
          {
            name: 'validate_plan',
            description: 'Validate a draft schedule.',
            argumentSchema: {
              query: { kind: 'string', min: 1, max: 100, required: true },
              stops: { kind: 'array', required: true },
              budget: { kind: 'integer', min: 0, max: 5_000_000 },
              district: {
                kind: 'enum',
                values: ['quan-1', 'quan-3'],
              },
            },
          },
        ],
      }),
    );

    expect(calls[0]?.body.tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'validate_plan',
          description: 'Validate a draft schedule.',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', minLength: 1, maxLength: 100 },
              stops: { type: 'array', items: { type: 'object' } },
              budget: { type: 'integer', minimum: 0, maximum: 5_000_000 },
              district: { type: 'string', enum: ['quan-1', 'quan-3'] },
            },
            required: ['query', 'stops'],
          },
        },
      },
    ]);
  });

  it('DS-06: malformed JSON tool arguments return a safe error, never {}', async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'call_bad',
                  type: 'function',
                  function: {
                    name: 'get_weather',
                    arguments: '{"date":',
                  },
                },
              ],
            },
          },
        ],
      }),
    );
    const provider = new DeepSeekModelProvider({
      apiKey: 'sk-test-key',
      fetchImpl,
    });

    const response = await provider.complete(request());

    expect(response.kind).toBe('error');
    expect(response.kind === 'error' && response.message).toContain(
      'malformed JSON',
    );
  });

  it.each([
    { name: 'JSON array', rawArgs: '[1,2,3]' },
    { name: 'JSON string primitive', rawArgs: '"2026-12-14"' },
    { name: 'JSON number primitive', rawArgs: '42' },
    { name: 'JSON null', rawArgs: 'null' },
  ])(
    'DS-06b: non-object tool arguments ($name) return a safe error',
    async ({ rawArgs }) => {
      const { fetchImpl } = fakeFetch(() =>
        jsonResponse({
          choices: [
            {
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_non_obj',
                    type: 'function',
                    function: {
                      name: 'get_weather',
                      arguments: rawArgs,
                    },
                  },
                ],
              },
            },
          ],
        }),
      );
      const provider = new DeepSeekModelProvider({
        apiKey: 'sk-test-key',
        fetchImpl,
      });

      const response = await provider.complete(request());

      expect(response).toEqual({
        kind: 'error',
        message: 'DeepSeek returned tool arguments that are not a JSON object.',
      });
    },
  );

  it.each([
    {
      name: 'missing id',
      toolCall: {
        type: 'function',
        function: { name: 'get_weather', arguments: '{"date":"2026-12-14"}' },
      },
      expected: 'without an id',
    },
    {
      name: 'missing function name',
      toolCall: {
        id: 'call_no_name',
        type: 'function',
        function: { arguments: '{"date":"2026-12-14"}' },
      },
      expected: 'without a name',
    },
  ])(
    'DS-06c: tool call $name returns a safe error with no fallback id',
    async ({ toolCall, expected }) => {
      const { fetchImpl } = fakeFetch(() =>
        jsonResponse({
          choices: [
            {
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [toolCall],
              },
            },
          ],
        }),
      );
      const provider = new DeepSeekModelProvider({
        apiKey: 'sk-test-key',
        fetchImpl,
      });

      const response = await provider.complete(request());

      expect(response.kind).toBe('error');
      expect(response.kind === 'error' && response.message).toContain(expected);
    },
  );

  it('DS-06d: prioritizes tool calls when both content and tool_calls are present', async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({
        choices: [
          {
            message: {
              role: 'assistant',
              content: 'Let me check the weather first.',
              tool_calls: [
                {
                  id: 'call_both_1',
                  type: 'function',
                  function: {
                    name: 'get_weather',
                    arguments: '{"date":"2026-12-14"}',
                  },
                },
              ],
            },
          },
        ],
      }),
    );
    const provider = new DeepSeekModelProvider({
      apiKey: 'sk-test-key',
      fetchImpl,
    });

    expect(await provider.complete(request())).toEqual({
      kind: 'tool-calls',
      calls: [
        {
          id: 'call_both_1',
          name: 'get_weather',
          arguments: { date: '2026-12-14' },
        },
      ],
    });
  });

  it.each([
    { name: 'missing choices', payload: {} },
    { name: 'empty choices', payload: { choices: [] } },
    { name: 'missing message', payload: { choices: [{}] } },
    { name: 'non-object message', payload: { choices: [{ message: 'bad' }] } },
    {
      name: 'invalid tool_calls type',
      payload: {
        choices: [
          {
            message: {
              role: 'assistant',
              content: 'fallback text',
              tool_calls: 'not-an-array',
            },
          },
        ],
      },
    },
    {
      name: 'empty content and no tool_calls',
      payload: { choices: [{ message: { role: 'assistant', content: '' } }] },
    },
  ])(
    'DS-07: empty or malformed response ($name) returns an error',
    async ({ payload }) => {
      const { fetchImpl } = fakeFetch(() => jsonResponse(payload));
      const provider = new DeepSeekModelProvider({
        apiKey: 'sk-test-key',
        fetchImpl,
      });

      const response = await provider.complete(request());

      expect(response.kind).toBe('error');
    },
  );

  it('DS-08: invalid JSON response body returns an error', async () => {
    const { fetchImpl } = fakeFetch(
      () => new Response('not-json', { status: 200 }),
    );
    const provider = new DeepSeekModelProvider({
      apiKey: 'sk-test-key',
      fetchImpl,
    });

    const response = await provider.complete(request());

    expect(response.kind).toBe('error');
  });

  it.each([
    [429, 'RATE_LIMITED'],
    [503, 'UNAVAILABLE'],
    [401, 'UNAUTHENTICATED'],
    [403, 'UNAUTHENTICATED'],
    [400, 'INVALID_REQUEST'],
  ])(
    'DS-09: HTTP %i maps to %s without exposing raw body or URL',
    async (status, expected) => {
      const secret = 'sk-super-secret-value';
      const { fetchImpl } = fakeFetch(
        () =>
          new Response(
            `raw provider error containing ${secret} and https://api.deepseek.com/chat/completions`,
            { status },
          ),
      );
      const provider = new DeepSeekModelProvider({
        apiKey: secret,
        fetchImpl,
      });

      const response = await provider.complete(request());
      const serialized = JSON.stringify(response);

      expect(response.kind).toBe('error');
      expect(response.kind === 'error' && response.message).toContain(expected);
      expect(serialized).not.toContain(secret);
      expect(serialized).not.toContain('raw provider error');
      expect(serialized).not.toContain('https://api.deepseek.com');
    },
  );

  it('DS-10: network error without HTTP status returns safe UNKNOWN error and redacts key', async () => {
    const secret = 'sk-network-secret';
    const { fetchImpl } = fakeFetch(async () => {
      throw new Error(`ECONNREFUSED with key ${secret} at 10.0.0.1:443`);
    });
    const provider = new DeepSeekModelProvider({
      apiKey: secret,
      fetchImpl,
    });

    const response = await provider.complete(request());
    const serialized = JSON.stringify(response);

    expect(response).toMatchObject({
      kind: 'error',
      message: expect.stringContaining('UNKNOWN'),
    });
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain('10.0.0.1');
  });

  it('DS-11: respects request.timeoutMs and aborts fetch on timeout', async () => {
    let observedSignal: AbortSignal | undefined;
    const { fetchImpl } = fakeFetch((_url, init) => {
      observedSignal = init.signal ?? undefined;

      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        );
      });
    });
    const provider = new DeepSeekModelProvider({
      apiKey: 'sk-test-key',
      fetchImpl,
    });

    const response = await provider.complete(request({ timeoutMs: 15 }));

    expect(observedSignal).toBeInstanceOf(AbortSignal);
    expect(observedSignal?.aborted).toBe(true);
    expect(response).toEqual({ kind: 'cancelled' });
  });

  it('DS-12: forwards external request.signal cancellation and cleans up listener', async () => {
    const external = new AbortController();
    const { fetchImpl } = fakeFetch((_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        );
      });
    });
    const provider = new DeepSeekModelProvider({
      apiKey: 'sk-test-key',
      fetchImpl,
    });

    const promise = provider.complete(request({ signal: external.signal }));

    external.abort();
    expect(await promise).toEqual({ kind: 'cancelled' });
  });

  it('DS-13: returns cancelled immediately when request.signal is already aborted', async () => {
    const external = new AbortController();

    external.abort();
    const { calls, fetchImpl } = fakeFetch(() =>
      jsonResponse({ choices: [{ message: { content: 'never' } }] }),
    );
    const provider = new DeepSeekModelProvider({
      apiKey: 'sk-test-key',
      fetchImpl,
    });

    expect(
      await provider.complete(request({ signal: external.signal })),
    ).toEqual({ kind: 'cancelled' });
    expect(calls).toHaveLength(0);
  });

  it('DS-14: uses configured model ID, endpoint, and Authorization header', async () => {
    const { calls, fetchImpl } = fakeFetch(() =>
      jsonResponse({
        choices: [{ message: { role: 'assistant', content: 'ok' } }],
      }),
    );
    const defaultProvider = new DeepSeekModelProvider({
      apiKey: 'sk-test-key',
      fetchImpl,
    });

    await defaultProvider.complete(request());

    expect(defaultProvider.id).toBe(`deepseek:${DEFAULT_DEEPSEEK_MODEL}`);
    expect(calls[0]?.url).toBe(DEFAULT_DEEPSEEK_ENDPOINT);
    expect(calls[0]?.body.model).toBe(DEFAULT_DEEPSEEK_MODEL);
    expect(calls[0]?.init.headers).toMatchObject({
      'Content-Type': 'application/json',
      Authorization: 'Bearer sk-test-key',
    });

    const customProvider = new DeepSeekModelProvider({
      apiKey: 'sk-custom',
      model: 'deepseek-reasoner',
      endpoint: 'https://custom.deepseek.test/v1/chat/completions',
      fetchImpl,
    });

    await customProvider.complete(request());

    expect(customProvider.id).toBe('deepseek:deepseek-reasoner');
    expect(calls[1]?.url).toBe(
      'https://custom.deepseek.test/v1/chat/completions',
    );
    expect(calls[1]?.body.model).toBe('deepseek-reasoner');
  });

  it('DS-15: missing DEEPSEEK_API_KEY throws MissingDeepSeekApiKeyError naming the variable', () => {
    expect(() => deepseekConfigFromEnv({})).toThrow(MissingDeepSeekApiKeyError);

    const error = new MissingDeepSeekApiKeyError();

    expect(error.message).toContain('DEEPSEEK_API_KEY');
    expect(deepseekConfigFromEnv({ DEEPSEEK_API_KEY: 'sk-ok' })).toEqual({
      apiKey: 'sk-ok',
      model: DEFAULT_DEEPSEEK_MODEL,
    });
    expect(
      deepseekConfigFromEnv({
        DEEPSEEK_API_KEY: 'sk-ok',
        DEEPSEEK_MODEL: 'deepseek-reasoner',
      }),
    ).toEqual({
      apiKey: 'sk-ok',
      model: 'deepseek-reasoner',
    });
  });

  it('DS-16: finish_reason=stop accepts non-empty text content as final', async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({
        choices: [
          {
            finish_reason: 'stop',
            message: { role: 'assistant', content: 'Complete answer.' },
          },
        ],
      }),
    );
    const provider = new DeepSeekModelProvider({
      apiKey: 'sk-test-key',
      fetchImpl,
    });

    expect(await provider.complete(request())).toEqual({
      kind: 'final',
      content: 'Complete answer.',
    });
  });

  it('DS-17: finish_reason=tool_calls validates and returns tool calls, and errors if none are present', async () => {
    const { fetchImpl: withCalls } = fakeFetch(() =>
      jsonResponse({
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'call_fr_1',
                  type: 'function',
                  function: {
                    name: 'get_weather',
                    arguments: '{"date":"2026-12-14"}',
                  },
                },
              ],
            },
          },
        ],
      }),
    );
    const okProvider = new DeepSeekModelProvider({
      apiKey: 'sk-test-key',
      fetchImpl: withCalls,
    });

    expect(await okProvider.complete(request())).toEqual({
      kind: 'tool-calls',
      calls: [
        {
          id: 'call_fr_1',
          name: 'get_weather',
          arguments: { date: '2026-12-14' },
        },
      ],
    });

    const { fetchImpl: emptyCalls } = fakeFetch(() =>
      jsonResponse({
        choices: [
          {
            finish_reason: 'tool_calls',
            message: { role: 'assistant', content: 'ignored', tool_calls: [] },
          },
        ],
      }),
    );
    const errProvider = new DeepSeekModelProvider({
      apiKey: 'sk-test-key',
      fetchImpl: emptyCalls,
    });

    expect(await errProvider.complete(request())).toEqual({
      kind: 'error',
      message: 'DeepSeek finished with tool_calls but returned no tool calls.',
    });
  });

  it.each([
    {
      name: 'truncated text',
      choice: {
        finish_reason: 'length',
        message: { role: 'assistant', content: '{"partial":' },
      },
    },
    {
      name: 'truncated tool call',
      choice: {
        finish_reason: 'length',
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'call_trunc',
              type: 'function',
              function: {
                name: 'get_weather',
                arguments: '{"date":"2026-12-14"}',
              },
            },
          ],
        },
      },
    },
  ])(
    'DS-18: finish_reason=length ($name) returns a safe truncation error',
    async ({ choice }) => {
      const { fetchImpl } = fakeFetch(() =>
        jsonResponse({ choices: [choice] }),
      );
      const provider = new DeepSeekModelProvider({
        apiKey: 'sk-test-key',
        fetchImpl,
      });

      const response = await provider.complete(request());

      expect(response).toEqual({
        kind: 'error',
        message:
          'DeepSeek response was truncated due to the output token limit.',
      });
    },
  );
});
