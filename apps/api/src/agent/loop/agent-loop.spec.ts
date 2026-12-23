import { describe, expect, it, vi } from 'vitest';

// This file's runs must not spend the deployment's budget, and must not depend
// on what another test already spent: the process ledger is replaced by an
// uncapped one, while the real ledger stays available for the cap cases.
vi.mock('../../observability/spend-cap.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../observability/spend-cap.js')>();

  return {
    ...actual,
    processSpendLedger: () =>
      actual.createSpendLedger({
        capMicros: 0,
        currency: 'USD',
        whenCostUnknown: 'allow',
        source: 'test',
      }),
  };
});

import { ToolRegistry } from '../tools/registry.js';
import { getWeatherTool } from '../tools/get-weather.tool.js';
import { buildWeather } from '../domain/weather.js';
import type {
  ModelProvider,
  ModelRequest,
  ModelResponse,
} from '../port/model-provider.js';
import { AgentLoop, AGENT_LIMITS } from './agent-loop.js';
import type { RunLogEntry } from './run-log.js';
import { createSpendLedger } from '../../observability/spend-cap.js';
import type { SpendLedger } from '../../observability/spend-cap.js';

const context = { userId: 'u1', groupId: null };

/** A model that replays a script and records every request it receives. */
function fakeModel(script: ModelResponse[]) {
  const requests: ModelRequest[] = [];
  let index = 0;

  const provider: ModelProvider = {
    id: 'fake-model',
    complete: async (request) => {
      requests.push(request);

      const next = script[index] ?? {
        kind: 'final',
        content: '{"draft":null}',
      };

      index += 1;

      return next;
    },
  };

  return { provider, requests, calls: () => index };
}

/** A clock the test advances explicitly: no real sleeping. */ function fakeClock(
  start = 0,
) {
  let now = start;
  const listeners: (() => void)[] = [];

  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
      listeners.forEach((listener) => listener());
    },
    onAdvance: (listener: () => void) => listeners.push(listener),
  };
}

function registry() {
  const r = new ToolRegistry();
  const executed: string[] = [];

  for (const name of [
    'get_profile',
    'search_places',
    'get_menu',
    'get_travel_time',
    'get_weather',
    'compute_cost',
    'validate_plan',
  ]) {
    r.register({
      name,
      description: 'test tool',
      arguments: {},
      parse: () => ({ ok: true as const, value: {} }),
      execute: async () => {
        executed.push(name);

        return { ok: true as const, data: { tool: name } };
      },
      run: async () => ({ ok: true as const, data: {} }),
    });
  }

  return { registry: r, executed };
}

function toolCall(
  name = 'get_weather',
  args: unknown = { date: '2026-12-14' },
) {
  return {
    kind: 'tool-calls' as const,
    calls: [{ id: 'c1', name, arguments: args }],
  };
}

function loop(
  script: ModelResponse[],
  extra: {
    clock?: ReturnType<typeof fakeClock>;
    spendLedger?: SpendLedger;
  } = {},
) {
  const model = fakeModel(script);
  const tools = registry();
  const clock = extra.clock ?? fakeClock();

  return {
    ...model,
    ...tools,
    clock,
    agent: new AgentLoop({
      model: model.provider,
      registry: tools.registry,
      now: clock.now,
      validateDraft: { validate: async () => [] },
      // A fresh uncapped ledger by default: a unit test must not spend the
      // deployment's budget or depend on what other tests already spent.
      spendLedger:
        extra.spendLedger ??
        createSpendLedger({
          capMicros: 0,
          currency: 'USD',
          whenCostUnknown: 'allow',
          source: 'test',
        }),
    }),
  };
}

const validDraft = JSON.stringify({
  days: [
    {
      date: '2026-12-14',
      stops: [
        {
          placeId: 'p001',
          startAt: '2026-12-14T09:00:00+07:00',
          endAt: '2026-12-14T10:00:00+07:00',
          selectedItems: [
            { itemId: 'p001-m1', quantity: 1, memberIds: ['u1'] },
          ],
        },
      ],
    },
  ],
});

describe('AgentLoop', () => {
  it('AL-01: a tool call is dispatched and its result returned to the model', async () => {
    const { agent, executed, requests } = loop([
      toolCall('get_weather'),
      { kind: 'final', content: validDraft },
    ]);

    const result = await agent.run('Plan a day', context);

    expect(executed).toEqual(['get_weather']);
    expect(
      requests[1]?.messages.some((message) => message.role === 'tool'),
    ).toBe(true);
    expect(result.status).toBe('completed');
  });

  it('AL-01b: a provider signature on a call survives into the assistant message', async () => {
    // Gemini 3 attaches an opaque token to every function call and rejects the
    // next turn if it is missing, so the loop must carry it through unchanged.
    const { agent, requests } = loop([
      {
        kind: 'tool-calls',
        calls: [
          {
            id: 'c1',
            name: 'get_weather',
            arguments: { date: '2026-12-14' },
            signature: 'opaque-token',
          },
        ],
      },
      { kind: 'final', content: validDraft },
    ]);

    await agent.run('Plan a day', context);

    const assistant = requests[1]?.messages.find(
      (message) => message.role === 'assistant',
    );

    expect(
      assistant?.role === 'assistant' ? assistant.toolCalls?.[0] : undefined,
    ).toMatchObject({ id: 'c1', signature: 'opaque-token' });
  });

  it('AL-02: an unknown tool name is rejected, not executed', async () => {
    const { agent, executed } = loop([
      toolCall('delete_everything'),
      { kind: 'final', content: validDraft },
    ]);

    const result = await agent.run('Plan a day', context);

    expect(executed).toEqual([]);
    expect(result.toolCalls).toHaveLength(1);
  });

  it('AL-03: model-supplied identity cannot override the session', async () => {
    // A tool whose parse rejects unknown keys, as the real get_profile does.
    let seen: unknown = null;
    const r = new ToolRegistry();

    for (const name of [
      'get_profile',
      'search_places',
      'get_menu',
      'get_travel_time',
      'get_weather',
      'compute_cost',
      'validate_plan',
    ]) {
      r.register({
        name,
        description: 'test tool',
        arguments: {},
        parse: (raw: unknown) => {
          if (typeof raw === 'object' && raw !== null) {
            for (const key of Object.keys(raw)) {
              if (key !== 'date') {
                return {
                  ok: false as const,
                  code: 'INVALID_ARGUMENTS' as const,
                  message: `Unknown argument "${key}"`,
                };
              }
            }
          }

          return { ok: true as const, value: {} };
        },
        execute: async (_parsed, ctx) => {
          seen = ctx;

          return { ok: true as const, data: {} };
        },
        run: async () => ({ ok: true as const, data: {} }),
      });
    }

    const model = fakeModel([
      toolCall('get_profile', { userId: 'u2', groupId: 'g2' }),
      { kind: 'final', content: validDraft },
    ]);
    const agent = new AgentLoop({
      model: model.provider,
      registry: r,
      now: () => 0,
      validateDraft: { validate: async () => [] },
    });

    const result = await agent.run('Plan a day', context);

    // The identity arguments are rejected, so the tool never runs with them.
    expect(seen).toBeNull();
    expect(result.toolCalls[0]?.ok).toBe(false);
  });

  it('AL-04: an invalid final draft never reaches validate_plan', async () => {
    const { agent, executed } = loop([
      { kind: 'final', content: '{"nope":true}' },
    ]);

    const result = await agent.run('Plan a day', context);

    expect(executed).not.toContain('validate_plan');
    expect(result.status).toBe('failed');
  });

  it('AL-05: at most two repair rounds are sent', async () => {
    const { agent, calls } = loop([
      { kind: 'final', content: '{"nope":true}' },
      { kind: 'final', content: '{"nope":true}' },
      { kind: 'final', content: '{"nope":true}' },
      { kind: 'final', content: '{"nope":true}' },
    ]);

    const result = await agent.run('Plan a day', context);

    // 1 initial + 2 repairs = 3 model requests; a 4th is never sent.
    expect(calls()).toBe(3);
    expect(result.limitReached).toBe('REPAIR_ROUNDS');
  });

  it('AL-05b: the violations that stopped a repair are kept in the warnings', async () => {
    const model = fakeModel([
      { kind: 'final', content: validDraft },
      { kind: 'final', content: validDraft },
      { kind: 'final', content: validDraft },
    ]);
    const agent = new AgentLoop({
      model: model.provider,
      registry: registry().registry,
      now: () => 0,
      validateDraft: {
        validate: async () => [
          'CLOSED: place p117 is shut at 10:10',
          'RAIN: wet',
        ],
      },
    });

    const result = await agent.run('Plan a day', context);
    const reported = result.warnings.join(' ');

    expect(result.limitReached).toBe('REPAIR_ROUNDS');
    expect(reported).toContain('CLOSED: place p117 is shut at 10:10');
    expect(reported).toContain('RAIN: wet');
  });

  it('AL-06: exactly 12 tool calls execute and the 13th is never dispatched', async () => {
    const many = Array.from({ length: 15 }, () => toolCall('get_weather'));
    const { agent, executed } = loop([
      ...many,
      { kind: 'final', content: validDraft },
    ]);

    const result = await agent.run('Plan a day', context);

    expect(executed).toHaveLength(12);
    expect(result.toolCalls).toHaveLength(12);
    expect(result.limitReached).toBe('TOOL_CALLS');
  });

  it('AL-06b: the model is told how many calls are left before the budget runs out', async () => {
    const many = Array.from({ length: 15 }, () => toolCall('get_weather'));
    const { agent, requests } = loop([...many]);

    await agent.run('Plan a day', context);

    const nudgesIn = (index: number) =>
      (requests[index]?.messages ?? [])
        .filter(
          (message) =>
            message.role === 'user' && message.content.includes('left. Return'),
        )
        .map((message) => (message.role === 'user' ? message.content : ''));

    // requests[i] is the turn sent after i dispatches, and the history grows.
    expect(nudgesIn(9)).toHaveLength(0);
    expect(nudgesIn(10)).toHaveLength(1);
    expect(nudgesIn(10)[0]).toContain('2 tool calls left');
    expect(nudgesIn(11)).toHaveLength(2);
    expect(nudgesIn(11)[1]).toContain('1 tool call left');
    // After the 12th call nothing is left to warn about: the limit ends the run.
    expect(nudgesIn(12)).toHaveLength(2);
  });

  it('AL-07: a failed tool call still counts toward the budget', async () => {
    const r = new ToolRegistry();

    for (const name of [
      'get_profile',
      'search_places',
      'get_menu',
      'get_travel_time',
      'get_weather',
      'compute_cost',
      'validate_plan',
    ]) {
      r.register({
        name,
        description: 'test tool',
        arguments: {},
        parse: () => ({ ok: true as const, value: {} }),
        execute: async () => ({
          ok: false as const,
          code: 'NO_DATA' as const,
          message: 'boom',
        }),
        run: async () => ({ ok: true as const, data: {} }),
      });
    }

    const model = fakeModel(
      Array.from({ length: 13 }, () => toolCall('get_weather')),
    );
    const agent = new AgentLoop({
      model: model.provider,
      registry: r,
      now: () => 0,
      validateDraft: { validate: async () => [] },
    });

    const result = await agent.run('Plan a day', context);

    expect(result.toolCalls).toHaveLength(12);
    expect(result.limitReached).toBe('TOOL_CALLS');
  });

  it('AL-08: a timeout stops further model requests and tool calls', async () => {
    const clock = fakeClock();
    let advanced = false;

    const script: ModelResponse[] = [
      toolCall('get_weather'),
      toolCall('get_weather'),
      { kind: 'final', content: validDraft },
    ];

    // The first model call consumes the whole 90-second budget.
    const model: ModelProvider = {
      id: 'slow-model',
      complete: async () => {
        if (!advanced) {
          advanced = true;
          clock.advance(AGENT_LIMITS.timeoutMs);
        }

        return script.shift() ?? { kind: 'final', content: validDraft };
      },
    };
    const tools = registry();
    const agent = new AgentLoop({
      model,
      registry: tools.registry,
      now: clock.now,
      validateDraft: { validate: async () => [] },
    });

    const result = await agent.run('Plan a day', context);

    expect(result.limitReached).toBe('TIMEOUT');
    expect(tools.executed).toEqual([]);
  });

  it('AL-09: a timeout with a previous draft returns it with a warning', async () => {
    const clock = fakeClock();
    let requests = 0;

    // The first answer is a valid draft but the validator still objects, so a
    // repair is requested; that repair call runs past the deadline.
    const model: ModelProvider = {
      id: 'slow-model',
      complete: async () => {
        requests += 1;

        if (requests === 1) {
          return { kind: 'final', content: validDraft };
        }

        clock.advance(AGENT_LIMITS.timeoutMs);

        return { kind: 'final', content: validDraft };
      },
    };
    const tools = registry();
    const agent = new AgentLoop({
      model,
      registry: tools.registry,
      now: clock.now,
      validateDraft: {
        validate: async (draft) =>
          draft === null ? ['no draft'] : ['RAIN: stop 0 is wet'],
      },
    });

    const result = await agent.run('Plan a day', context);

    expect(result.limitReached).toBe('TIMEOUT');
    expect(result.draft).not.toBeNull();
    expect(result.warnings.join(' ')).toContain('TIMEOUT');
  });

  it('AL-10: a provider error is reported, never thrown', async () => {
    const { agent } = loop([{ kind: 'error', message: 'provider exploded' }]);

    const result = await agent.run('Plan a day', context);

    expect(result.status).toBe('failed');
    expect(result.warnings.join(' ')).toContain('provider');
  });

  it('AL-11: the loop adds no secret-looking text of its own (the name/email guarantee is GP-11b)', async () => {
    const { agent, requests } = loop([{ kind: 'final', content: validDraft }]);

    const result = await agent.run('Plan a day', context);
    const everything = JSON.stringify({ requests, result });

    expect(everything).not.toContain('@');
    expect(everything).not.toContain('apiKey');
    expect(everything).not.toContain('sk-');
  });

  it('AL-12: the limits are exactly 2 repairs, 12 calls and 90 seconds', () => {
    expect(AGENT_LIMITS).toEqual({
      repairRounds: 2,
      toolCalls: 12,
      timeoutMs: 90_000,
    });
  });

  it('AL-13: a business validator is mandatory (no silent-success fallback)', () => {
    const model = fakeModel([{ kind: 'final', content: validDraft }]);
    const tools = registry();

    // The type system forbids it, and a missing validator is a runtime failure.
    const agent = new AgentLoop({
      model: model.provider,
      registry: tools.registry,
      now: () => 0,
      validateDraft: {
        validate: async () => {
          throw new Error('validator is not wired');
        },
      },
    });

    return agent.run('Plan a day', context).then((result) => {
      expect(result.status).not.toBe('completed');
    });
  });

  it('AL-14: a schema-valid draft with business violations is repaired', async () => {
    const model = fakeModel([
      { kind: 'final', content: validDraft },
      { kind: 'final', content: validDraft },
    ]);
    const tools = registry();
    const agent = new AgentLoop({
      model: model.provider,
      registry: tools.registry,
      now: () => 0,
      validateDraft: { validate: async () => ['RAIN: stop 0 is wet'] },
    });

    const result = await agent.run('Plan a day', context);

    expect(result.repairRounds).toBe(2);
    expect(result.status).toBe('incomplete');
    expect(result.limitReached).toBe('REPAIR_ROUNDS');
  });

  it('AL-15: a schema-invalid draft never reaches the business validator', async () => {
    let calls = 0;
    const model = fakeModel([{ kind: 'final', content: '{"nope":true}' }]);
    const tools = registry();
    const agent = new AgentLoop({
      model: model.provider,
      registry: tools.registry,
      now: () => 0,
      validateDraft: {
        validate: async () => {
          calls += 1;

          return [];
        },
      },
    });

    await agent.run('Plan a day', context);

    expect(calls).toBe(0);
  });

  it('AL-16: a validator exception never yields a completed run', async () => {
    const model = fakeModel([
      { kind: 'final', content: validDraft },
      { kind: 'final', content: validDraft },
      { kind: 'final', content: validDraft },
    ]);
    const tools = registry();
    const agent = new AgentLoop({
      model: model.provider,
      registry: tools.registry,
      now: () => 0,
      validateDraft: {
        validate: async () => {
          throw new Error('validator exploded');
        },
      },
    });

    const result = await agent.run('Plan a day', context);

    expect(result.status).not.toBe('completed');
  });

  it('AL-17: a model promise that never resolves still times out', async () => {
    vi.useFakeTimers();

    try {
      const tools = registry();
      const agent = new AgentLoop({
        model: {
          id: 'hanging-model',
          complete: () => new Promise<never>(() => undefined),
        },
        registry: tools.registry,
        now: () => Date.now(),
        validateDraft: { validate: async () => [] },
      });

      const pending = agent.run('Plan a day', context);

      await vi.advanceTimersByTimeAsync(AGENT_LIMITS.timeoutMs + 1);

      const result = await pending;

      expect(result.limitReached).toBe('TIMEOUT');
      expect(result.status).toBe('failed');
    } finally {
      vi.useRealTimers();
    }
  });

  it('AL-18: a tool promise that never resolves still times out', async () => {
    vi.useFakeTimers();

    try {
      const r = new ToolRegistry();

      for (const name of [
        'get_profile',
        'search_places',
        'get_menu',
        'get_travel_time',
        'get_weather',
        'compute_cost',
        'validate_plan',
      ]) {
        r.register({
          name,
          description: 'hanging tool',
          arguments: {},
          parse: () => ({ ok: true as const, value: {} }),
          execute: () => new Promise<never>(() => undefined),
          run: async () => ({ ok: true as const, data: {} }),
        });
      }

      const model = fakeModel([toolCall('get_weather')]);
      const agent = new AgentLoop({
        model: model.provider,
        registry: r,
        now: () => Date.now(),
        validateDraft: { validate: async () => [] },
      });

      const pending = agent.run('Plan a day', context);

      await vi.advanceTimersByTimeAsync(AGENT_LIMITS.timeoutMs + 1);

      const result = await pending;

      expect(result.limitReached).toBe('TIMEOUT');
    } finally {
      vi.useRealTimers();
    }
  });

  it('AL-19: a model that resolves after the deadline cannot complete the run', async () => {
    let clock = 0;
    const agent = new AgentLoop({
      model: {
        id: 'late-model',
        complete: async () => {
          clock = AGENT_LIMITS.timeoutMs + 1;

          return { kind: 'final', content: validDraft };
        },
      },
      registry: registry().registry,
      now: () => clock,
      validateDraft: { validate: async () => [] },
    });

    const result = await agent.run('Plan a day', context);

    expect(result.status).not.toBe('completed');
    expect(result.limitReached).toBe('TIMEOUT');
  });

  it('AL-20: a tool that resolves after the deadline cannot complete the run', async () => {
    let clock = 0;
    const r = new ToolRegistry();

    for (const name of [
      'get_profile',
      'search_places',
      'get_menu',
      'get_travel_time',
      'get_weather',
      'compute_cost',
      'validate_plan',
    ]) {
      r.register({
        name,
        description: 'slow tool',
        arguments: {},
        parse: () => ({ ok: true as const, value: {} }),
        execute: async () => {
          clock = AGENT_LIMITS.timeoutMs + 1;

          return { ok: true as const, data: {} };
        },
        run: async () => ({ ok: true as const, data: {} }),
      });
    }

    const model = fakeModel([
      toolCall('get_weather'),
      { kind: 'final', content: validDraft },
    ]);
    const agent = new AgentLoop({
      model: model.provider,
      registry: r,
      now: () => clock,
      validateDraft: { validate: async () => [] },
    });

    const result = await agent.run('Plan a day', context);

    expect(result.limitReached).toBe('TIMEOUT');
    expect(result.status).not.toBe('completed');
  });

  it('AL-21: the deadline expiring during repair stops further work', async () => {
    let clock = 0;
    let requests = 0;

    const agent = new AgentLoop({
      model: {
        id: 'fake',
        complete: async () => {
          requests += 1;

          if (requests > 1) {
            clock = AGENT_LIMITS.timeoutMs;
          }

          return { kind: 'final', content: validDraft };
        },
      },
      registry: registry().registry,
      now: () => clock,
      validateDraft: { validate: async () => ['RAIN: wet'] },
    });

    const result = await agent.run('Plan a day', context);

    expect(result.limitReached).toBe('TIMEOUT');
    expect(requests).toBeLessThanOrEqual(2);
  });

  it('AL-22: no tool is dispatched after the deadline', async () => {
    let clock = 0;
    const executed: string[] = [];
    const r = new ToolRegistry();

    for (const name of [
      'get_profile',
      'search_places',
      'get_menu',
      'get_travel_time',
      'get_weather',
      'compute_cost',
      'validate_plan',
    ]) {
      r.register({
        name,
        description: 'tool',
        arguments: {},
        parse: () => ({ ok: true as const, value: {} }),
        execute: async () => {
          executed.push(name);
          clock = AGENT_LIMITS.timeoutMs;

          return { ok: true as const, data: {} };
        },
        run: async () => ({ ok: true as const, data: {} }),
      });
    }

    const model = fakeModel([
      {
        kind: 'tool-calls',
        calls: [
          { id: 'c1', name: 'get_weather', arguments: {} },
          { id: 'c2', name: 'get_menu', arguments: {} },
        ],
      },
      { kind: 'final', content: validDraft },
    ]);
    const agent = new AgentLoop({
      model: model.provider,
      registry: r,
      now: () => clock,
      validateDraft: { validate: async () => [] },
    });

    const result = await agent.run('Plan a day', context);

    expect(executed).toEqual(['get_weather']);
    expect(result.limitReached).toBe('TIMEOUT');
  });

  it('AL-23: the assistant tool-call turn keeps ids, and results carry them back', async () => {
    const { agent, requests } = loop([
      {
        kind: 'tool-calls',
        calls: [
          { id: 'c1', name: 'get_weather', arguments: { date: '2026-12-14' } },
          { id: 'c2', name: 'get_menu', arguments: { place: 'p001' } },
        ],
      },
      { kind: 'final', content: validDraft },
    ]);

    await agent.run('Plan a day', context);

    const second = requests[1]?.messages ?? [];
    const assistant = second.find((message) => message.role === 'assistant');

    expect(
      assistant?.role === 'assistant' &&
        assistant.toolCalls?.map((call) => call.id),
    ).toEqual(['c1', 'c2']);

    const toolMessages = second.filter((message) => message.role === 'tool');

    expect(
      toolMessages.map(
        (message) => message.role === 'tool' && message.toolCallId,
      ),
    ).toEqual(['c1', 'c2']);
  });

  it('AL-24: duplicate tool-call ids reject the batch safely', async () => {
    const { agent, executed } = loop([
      {
        kind: 'tool-calls',
        calls: [
          { id: 'c1', name: 'get_weather', arguments: {} },
          { id: 'c1', name: 'get_menu', arguments: {} },
        ],
      },
      { kind: 'final', content: validDraft },
    ]);

    const result = await agent.run('Plan a day', context);

    expect(executed).toEqual([]);
    expect(result.status).not.toBe('completed');
  });

  it('AL-25: the model-facing metadata carries real descriptions and schemas', async () => {
    // The real tools, not stubs: their metadata is what the model would see.
    const r = new ToolRegistry();

    r.register(
      getWeatherTool(async () =>
        buildWeather({
          days: { '2026-12-14': { holiday: null, rain: Array(24).fill(0) } },
        }),
      ),
    );

    const model = fakeModel([{ kind: 'final', content: validDraft }]);

    const requests: ModelRequest[] = [];
    const recording: ModelProvider = {
      id: 'recording',
      complete: async (request) => {
        requests.push(request);

        return model.provider.complete(request);
      },
    };
    const recorded = new AgentLoop({
      model: recording,
      registry: r,
      now: () => 0,
      validateDraft: { validate: async () => [] },
    });

    await recorded.run('Plan a day', context);

    const weather = requests[0]?.tools.find(
      (tool) => tool.name === 'get_weather',
    );

    expect(weather?.description).not.toMatch(/^Backend tool/);
    expect(weather?.description.length).toBeGreaterThan(20);
    expect(weather?.argumentSchema.date).toEqual({
      kind: 'string',
      required: true,
    });
    expect(weather?.argumentSchema.hour).toEqual({
      kind: 'integer',
      required: false,
      min: 0,
      max: 23,
    });
    // Identity is never part of a tool's arguments.
    expect(Object.keys(weather?.argumentSchema ?? {})).not.toContain('userId');
  });

  it('AL-26: one run log entry is emitted for a completed run, with its id', async () => {
    const entries: RunLogEntry[] = [];
    const model = fakeModel([{ kind: 'final', content: validDraft }]);
    const tools = registry();
    const agent = new AgentLoop({
      model: model.provider,
      registry: tools.registry,
      now: () => 0,
      validateDraft: { validate: async () => [] },
      onRunLogged: (entry) => entries.push(entry),
      runLogIdentity: {
        runId: 'run-1',
        requestId: 'req-1',
        userId: 'u1',
        groupId: null,
      },
    });

    await agent.run('Plan a day', context);

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      runId: 'run-1',
      requestId: 'req-1',
      userId: 'u1',
      status: 'completed',
      limitReached: null,
    });
  });

  it('AL-27: a limit hit is logged once, with the limit and the calls made', async () => {
    const entries: RunLogEntry[] = [];
    const model = fakeModel(
      Array.from({ length: 13 }, () => toolCall('get_weather')),
    );
    const tools = registry();
    const agent = new AgentLoop({
      model: model.provider,
      registry: tools.registry,
      now: () => 0,
      validateDraft: { validate: async () => [] },
      onRunLogged: (entry) => entries.push(entry),
    });

    await agent.run('Plan a day', context);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.limitReached).toBe('TOOL_CALLS');
    expect(entries[0]?.toolCalls).toHaveLength(12);
  });

  it('AL-28: a provider error is still logged', async () => {
    const entries: RunLogEntry[] = [];
    const model = fakeModel([{ kind: 'error', message: 'provider exploded' }]);
    const tools = registry();
    const agent = new AgentLoop({
      model: model.provider,
      registry: tools.registry,
      now: () => 0,
      validateDraft: { validate: async () => [] },
      onRunLogged: (entry) => entries.push(entry),
    });

    await agent.run('Plan a day', context);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.status).toBe('failed');
  });

  it('AL-29: a throwing log sink never fails the run', async () => {
    const model = fakeModel([{ kind: 'final', content: validDraft }]);
    const tools = registry();
    const agent = new AgentLoop({
      model: model.provider,
      registry: tools.registry,
      now: () => 0,
      validateDraft: { validate: async () => [] },
      onRunLogged: () => {
        throw new Error('disk full');
      },
    });

    const result = await agent.run('Plan a day', context);

    expect(result.status).toBe('completed');
  });

  it('AL-30: the logged entry carries no prompt, model output or tool result', async () => {
    const entries: RunLogEntry[] = [];
    const model = fakeModel([
      toolCall('get_weather'),
      { kind: 'final', content: validDraft },
    ]);
    const tools = registry();
    const agent = new AgentLoop({
      model: model.provider,
      registry: tools.registry,
      now: () => 0,
      validateDraft: { validate: async () => [] },
      onRunLogged: (entry) => entries.push(entry),
    });

    await agent.run('Plan a secret museum day for anna@example.com', context);

    const serialized = JSON.stringify(entries);

    expect(serialized).not.toContain('anna@example.com');
    expect(serialized).not.toContain('secret museum');
    expect(serialized).not.toContain('p001');
  });

  it('AL-31: onToolCall sees each dispatched call, in order, with the arguments the model sent', async () => {
    const seen: {
      seq: number;
      name: string;
      args: unknown;
      ok: boolean;
      code: string | null;
    }[] = [];
    const model = fakeModel([
      toolCall('get_weather', { date: '2026-12-14' }),
      toolCall('get_profile', { member: 'me' }),
      { kind: 'final', content: validDraft },
    ]);
    const tools = registry();
    const agent = new AgentLoop({
      model: model.provider,
      registry: tools.registry,
      now: () => 0,
      validateDraft: { validate: async () => [] },
      onToolCall: (call) =>
        seen.push({
          seq: call.seq,
          name: call.name,
          args: call.arguments,
          ok: call.ok,
          code: call.code,
        }),
    });

    await agent.run('Plan a day', context);

    expect(seen).toEqual([
      {
        seq: 1,
        name: 'get_weather',
        args: { date: '2026-12-14' },
        ok: true,
        code: null,
      },
      {
        seq: 2,
        name: 'get_profile',
        args: { member: 'me' },
        ok: true,
        code: null,
      },
    ]);
  });

  it('AL-32: onToolCall records a failed call as failed, never as ok', async () => {
    const seen: { name: string; ok: boolean; code: string | null }[] = [];
    const model = fakeModel([
      toolCall('not_a_tool', { x: 1 }),
      { kind: 'final', content: validDraft },
    ]);
    const tools = registry();
    const agent = new AgentLoop({
      model: model.provider,
      registry: tools.registry,
      now: () => 0,
      validateDraft: { validate: async () => [] },
      onToolCall: (call) =>
        seen.push({ name: call.name, ok: call.ok, code: call.code }),
    });

    await agent.run('Plan a day', context);

    expect(seen).toEqual([
      { name: 'not_a_tool', ok: false, code: 'INVALID_ARGUMENTS' },
    ]);
  });

  it('AL-33: onToolCall is never called for a tool the model did not call', async () => {
    const seen: string[] = [];
    const model = fakeModel([{ kind: 'final', content: validDraft }]);
    const tools = registry();
    const agent = new AgentLoop({
      model: model.provider,
      registry: tools.registry,
      now: () => 0,
      validateDraft: { validate: async () => [] },
      onToolCall: (call) => seen.push(call.name),
    });

    await agent.run('Plan a day', context);

    expect(seen).toEqual([]);
  });

  it('AL-34: a throwing onToolCall never fails the run', async () => {
    const model = fakeModel([
      toolCall('get_weather'),
      { kind: 'final', content: validDraft },
    ]);
    const tools = registry();
    const agent = new AgentLoop({
      model: model.provider,
      registry: tools.registry,
      now: () => 0,
      validateDraft: { validate: async () => [] },
      onToolCall: () => {
        throw new Error('disk full');
      },
    });

    const result = await agent.run('Plan a day', context);

    expect(result.status).toBe('completed');
  });

  it('AL-35: a successful dispatch is observed once, with outcome "ok"', async () => {
    const seen: string[] = [];
    const model = fakeModel([
      toolCall('get_weather'),
      { kind: 'final', content: validDraft },
    ]);
    const tools = registry();
    const agent = new AgentLoop({
      model: model.provider,
      registry: tools.registry,
      now: () => 0,
      validateDraft: { validate: async () => [] },
      onToolCall: (call) => seen.push(call.outcome),
    });

    const result = await agent.run('Plan a day', context);

    expect(seen).toEqual(['ok']);
    expect(result.toolCalls).toEqual([{ name: 'get_weather', ok: true }]);
  });

  it('AL-36: a tool error is observed once, with outcome "error"', async () => {
    const seen: { outcome: string; ok: boolean; code: string | null }[] = [];
    const model = fakeModel([
      toolCall('not_a_tool'),
      { kind: 'final', content: validDraft },
    ]);
    const tools = registry();
    const agent = new AgentLoop({
      model: model.provider,
      registry: tools.registry,
      now: () => 0,
      validateDraft: { validate: async () => [] },
      onToolCall: (call) =>
        seen.push({
          outcome: call.outcome,
          ok: call.ok,
          code: call.code,
        }),
    });

    const result = await agent.run('Plan a day', context);

    expect(seen).toEqual([
      { outcome: 'error', ok: false, code: 'INVALID_ARGUMENTS' },
    ]);
    expect(result.toolCalls).toEqual([{ name: 'not_a_tool', ok: false }]);
  });

  it('AL-37: a dispatch that never resolves is counted and logged once as a timeout', async () => {
    vi.useFakeTimers();

    try {
      const r = new ToolRegistry();

      for (const name of [
        'get_profile',
        'search_places',
        'get_menu',
        'get_travel_time',
        'get_weather',
        'compute_cost',
        'validate_plan',
      ]) {
        r.register({
          name,
          description: 'hanging tool',
          arguments: {},
          parse: () => ({ ok: true as const, value: {} }),
          execute: () => new Promise<never>(() => undefined),
          run: async () => ({ ok: true as const, data: {} }),
        });
      }

      const seen: { seq: number; outcome: string; ok: boolean }[] = [];
      const model = fakeModel([toolCall('get_weather')]);
      const agent = new AgentLoop({
        model: model.provider,
        registry: r,
        now: () => Date.now(),
        validateDraft: { validate: async () => [] },
        onToolCall: (call) =>
          seen.push({ seq: call.seq, outcome: call.outcome, ok: call.ok }),
      });

      const pending = agent.run('Plan a day', context);

      await vi.advanceTimersByTimeAsync(AGENT_LIMITS.timeoutMs + 1);

      const result = await pending;

      expect(result.limitReached).toBe('TIMEOUT');
      expect(seen).toEqual([{ seq: 1, outcome: 'timeout', ok: false }]);
      // The dispatch happened, so it is in the count...
      expect(result.toolCalls).toEqual([{ name: 'get_weather', ok: false }]);
      // ...and a timeout is never reported as a completed run.
      expect(result.status).not.toBe('completed');
    } finally {
      vi.useRealTimers();
    }
  });

  it('AL-38: a dispatch that settles after the timeout is not logged again', async () => {
    vi.useFakeTimers();

    try {
      const r = new ToolRegistry();
      let settle: ((value: { ok: true; data: unknown }) => void) | undefined;

      for (const name of [
        'get_profile',
        'search_places',
        'get_menu',
        'get_travel_time',
        'get_weather',
        'compute_cost',
        'validate_plan',
      ]) {
        r.register({
          name,
          description: 'late tool',
          arguments: {},
          parse: () => ({ ok: true as const, value: {} }),
          execute: () =>
            new Promise<{ ok: true; data: unknown }>((resolve) => {
              settle = resolve;
            }),
          run: async () => ({ ok: true as const, data: {} }),
        });
      }

      const seen: string[] = [];
      const model = fakeModel([toolCall('get_weather')]);
      const agent = new AgentLoop({
        model: model.provider,
        registry: r,
        now: () => Date.now(),
        validateDraft: { validate: async () => [] },
        onToolCall: (call) => seen.push(call.outcome),
      });

      const pending = agent.run('Plan a day', context);

      await vi.advanceTimersByTimeAsync(AGENT_LIMITS.timeoutMs + 1);

      const result = await pending;
      const snapshot = JSON.stringify(result);

      // The abandoned dispatch finally answers, long after the run is over.
      settle?.({ ok: true, data: { late: true } });
      await vi.advanceTimersByTimeAsync(0);

      expect(seen).toEqual(['timeout']);
      expect(JSON.stringify(result)).toBe(snapshot);
      expect(result.toolCalls).toEqual([{ name: 'get_weather', ok: false }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('AL-39: a timed-out dispatch counts toward the 12-call limit', async () => {
    vi.useFakeTimers();

    try {
      const r = new ToolRegistry();
      const executed: string[] = [];

      for (const name of [
        'get_profile',
        'search_places',
        'get_menu',
        'get_travel_time',
        'get_weather',
        'compute_cost',
        'validate_plan',
      ]) {
        r.register({
          name,
          description: 'hanging tool',
          arguments: {},
          parse: () => ({ ok: true as const, value: {} }),
          execute: () => {
            executed.push(name);

            return new Promise<never>(() => undefined);
          },
          run: async () => ({ ok: true as const, data: {} }),
        });
      }

      const seen: number[] = [];
      const model = fakeModel([toolCall('get_weather')]);
      const agent = new AgentLoop({
        model: model.provider,
        registry: r,
        now: () => Date.now(),
        validateDraft: { validate: async () => [] },
        onToolCall: (call) => seen.push(call.seq),
      });

      const pending = agent.run('Plan a day', context);

      await vi.advanceTimersByTimeAsync(AGENT_LIMITS.timeoutMs + 1);
      await pending;

      // One dispatch, one count, one log line: a hang is not free.
      expect(executed).toEqual(['get_weather']);
      expect(seen).toEqual([1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('AL-40: the 12-call limit still stops a 13th dispatch, timeouts included', async () => {
    const r = new ToolRegistry();
    const executed: string[] = [];

    for (const name of [
      'get_profile',
      'search_places',
      'get_menu',
      'get_travel_time',
      'get_weather',
      'compute_cost',
      'validate_plan',
    ]) {
      r.register({
        name,
        description: 'failing tool',
        arguments: {},
        parse: () => ({ ok: true as const, value: {} }),
        execute: async () => {
          executed.push(name);

          return { ok: false as const, code: 'NO_DATA' as const, message: 'x' };
        },
        run: async () => ({ ok: true as const, data: {} }),
      });
    }

    const seen: number[] = [];
    const model = fakeModel(
      Array.from({ length: 15 }, () => toolCall('get_weather')),
    );
    const agent = new AgentLoop({
      model: model.provider,
      registry: r,
      now: () => 0,
      validateDraft: { validate: async () => [] },
      onToolCall: (call) => seen.push(call.seq),
    });

    const result = await agent.run('Plan a day', context);

    expect(executed).toHaveLength(12);
    expect(seen).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(result.limitReached).toBe('TOOL_CALLS');
  });

  it('AL-41: the model request carries the run signal, aborted when the run times out', async () => {
    vi.useFakeTimers();

    try {
      const signals: (AbortSignal | undefined)[] = [];
      const model: ModelProvider = {
        id: 'hanging-model',
        complete: (request) => {
          signals.push(request.signal);

          return new Promise<ModelResponse>(() => undefined);
        },
      };
      const agent = new AgentLoop({
        model,
        registry: registry().registry,
        now: () => Date.now(),
        validateDraft: { validate: async () => [] },
      });

      const pending = agent.run('Plan a day', context);

      await vi.advanceTimersByTimeAsync(AGENT_LIMITS.timeoutMs + 1);

      const result = await pending;

      expect(result.limitReached).toBe('TIMEOUT');
      expect(signals).toHaveLength(1);
      // The underlying request is told to stop, not merely ignored.
      expect(signals[0]?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('AL-42: a cancelled model answer ends the run as a timeout, never as an error or a repair', async () => {
    let requests = 0;
    const agent = new AgentLoop({
      model: {
        id: 'cancelled-model',
        complete: async () => {
          requests += 1;

          return { kind: 'cancelled' };
        },
      },
      registry: registry().registry,
      now: () => 0,
      validateDraft: { validate: async () => [] },
    });

    const result = await agent.run('Plan a day', context);

    expect(result.limitReached).toBe('TIMEOUT');
    // One request: a cancellation never triggers a repair round.
    expect(requests).toBe(1);
    expect(result.repairRounds).toBe(0);
    expect(result.warnings.join(' ')).not.toContain('provider failed');
  });

  it('AL-43: an exhausted spend cap stops the run before any model call', async () => {
    const model = fakeModel([toolCall()]);
    // A ledger with one micro-USD left: no real call can be reserved for.
    const ledger = createSpendLedger({
      capMicros: 1,
      currency: 'USD',
      whenCostUnknown: 'refuse',
      source: 'test',
    });
    const agent = new AgentLoop({
      model: model.provider,
      registry: registry().registry,
      now: () => 0,
      validateDraft: { validate: async () => [] },
      spendLedger: ledger,
    });

    const result = await agent.run('Plan a day', context);

    // The refusal happens before dispatch: the provider is never asked.
    expect(model.calls()).toBe(0);
    expect(result.limitReached).toBe('SPEND_CAP');
    expect(result.status).toBe('failed');
    expect(result.warnings.join(' ')).toContain('SPEND_CAP');
    // A refused call reserves nothing.
    expect(ledger.snapshot().reservedMicros).toBe(0);
  });

  it('AL-44: a successful call settles its reservation with the real cost', async () => {
    const ledger = createSpendLedger({
      capMicros: 1_000_000,
      currency: 'USD',
      whenCostUnknown: 'refuse',
      source: 'test',
    });
    const model = fakeModel([
      {
        kind: 'final',
        content: validDraft,
        usage: { promptTokens: 1000, completionTokens: 200 },
      },
    ]);
    const agent = new AgentLoop({
      model: { ...model.provider, id: 'gemini:gemini-3.5-flash-lite' },
      registry: registry().registry,
      now: () => 0,
      validateDraft: { validate: async () => [] },
      spendLedger: ledger,
    });

    await agent.run('Plan a day', context);

    // 1000 input at $0.30/1M + 200 output at $2.50/1M = 300 + 500 micros.
    expect(ledger.snapshot()).toMatchObject({
      spentMicros: 800,
      reservedMicros: 0,
      unknownCostCalls: 0,
    });
  });

  it('AL-45: the run cost is the price of the summed tokens, not the sum of the per-call costs', async () => {
    // Three calls whose per-call costs each round down: summing the rounded
    // values would give 3 x 0 = 0, while the run's real cost is 1 micro.
    const ledger = createSpendLedger({
      capMicros: 1_000_000,
      currency: 'USD',
      whenCostUnknown: 'refuse',
      source: 'test',
    });
    const model = fakeModel([
      {
        kind: 'tool-calls',
        calls: [{ id: 'c1', name: 'get_weather', arguments: {} }],
        usage: { promptTokens: 1, completionTokens: 0 },
      },
      {
        kind: 'tool-calls',
        calls: [{ id: 'c2', name: 'get_weather', arguments: {} }],
        usage: { promptTokens: 1, completionTokens: 0 },
      },
      {
        kind: 'final',
        content: validDraft,
        usage: { promptTokens: 1, completionTokens: 0 },
      },
    ]);
    const agent = new AgentLoop({
      model: { ...model.provider, id: 'gemini:gemini-3.5-flash-lite' },
      registry: registry().registry,
      now: () => 0,
      validateDraft: { validate: async () => [] },
      spendLedger: ledger,
    });

    const result = await agent.run('Plan a day', context);

    // 3 input tokens at $0.30/1M = 0.9 micro, rounded once: 1.
    expect(result.usage).toMatchObject({
      promptTokens: 3,
      costMicros: 1,
      pricedCalls: 3,
      unpricedCalls: 0,
    });
  });
});
