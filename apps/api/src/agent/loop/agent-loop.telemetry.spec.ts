import { describe, expect, it, vi } from 'vitest';

// Fake model ids are not in the price table, and these runs must not spend the
// deployment's budget: the process ledger is replaced by an uncapped one here.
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
import type { ArgumentSpec } from '../domain/tool-arguments.js';
import type {
  ModelProvider,
  ModelRequest,
  ModelResponse,
} from '../port/model-provider.js';
import { AgentLoop, AGENT_LIMITS } from './agent-loop.js';
import type { TelemetryEvent } from '../../observability/event.js';
import { createTelemetryRecorder } from '../../observability/recorder.js';
import { createMemoryTelemetrySink } from '../../observability/sink.js';

const context = { userId: 'u1', groupId: null };

/** A model that replays a script and records every request. */
function fakeModel(script: ModelResponse[]) {
  const requests: ModelRequest[] = [];
  let index = 0;

  const provider: ModelProvider = {
    id: 'gemini:fake-model',
    complete: async (request) => {
      requests.push(request);

      const next = script[index] ?? { kind: 'final', content: '{}' };

      index += 1;

      return next;
    },
  };

  return { provider, requests };
}

/** A clock that only the test advances. */
function fakeClock() {
  let now = 1_000;

  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const ARGUMENTS: ArgumentSpec = {
  query: { kind: 'string', required: true },
};

/**
 * A registry with the seven tools. `search_places` validates its arguments for
 * real (a required `query`), so a structure verdict is an actual verdict.
 */
function registry(options: { readonly badEnvelope?: boolean } = {}) {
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
      arguments: name === 'search_places' ? ARGUMENTS : {},
      parse: (raw) =>
        name === 'search_places'
          ? typeof raw === 'object' &&
            raw !== null &&
            typeof (raw as Record<string, unknown>).query === 'string'
            ? { ok: true as const, value: raw }
            : {
                ok: false as const,
                code: 'INVALID_ARGUMENTS' as const,
                message: 'bad',
              }
          : { ok: true as const, value: {} },
      execute: async () =>
        options.badEnvelope === true
          ? ({ ok: false, code: 'NOT_A_CODE', message: '' } as never)
          : { ok: true as const, data: { tool: name } },
      run: async () => ({ ok: true as const, data: {} }),
    });
  }

  return r;
}

function harness(
  script: ModelResponse[],
  options: {
    readonly clock?: ReturnType<typeof fakeClock>;
    readonly validate?: (draft: unknown) => Promise<string[]>;
    readonly badEnvelope?: boolean;
    /** Replaces the executor of one tool, to exercise a throwing tool. */
    readonly executeOverride?: {
      readonly tool: string;
      readonly execute: () => Promise<never>;
    };
  } = {},
) {
  const memory = createMemoryTelemetrySink();
  const clock = options.clock ?? fakeClock();
  const model = fakeModel(script);

  const telemetry = createTelemetryRecorder({
    sink: memory.sink,
    now: () => 1_767_000_000_000,
    monotonic: clock.now,
  });

  const loop = new AgentLoop({
    model: model.provider,
    registry:
      options.executeOverride === undefined
        ? registry(options.badEnvelope === true ? { badEnvelope: true } : {})
        : (() => {
            const r = registry();
            const override = options.executeOverride;

            // A fresh registry with one tool replaced, so nothing is
            // registered twice.
            const rebuilt = new ToolRegistry();

            for (const name of r.names()) {
              rebuilt.register({
                name,
                description: 'test tool',
                arguments: name === 'search_places' ? ARGUMENTS : {},
                parse: (raw) =>
                  name === 'search_places'
                    ? typeof raw === 'object' &&
                      raw !== null &&
                      typeof (raw as Record<string, unknown>).query === 'string'
                      ? { ok: true as const, value: raw }
                      : {
                          ok: false as const,
                          code: 'INVALID_ARGUMENTS' as const,
                          message: 'bad',
                        }
                    : { ok: true as const, value: {} },
                execute:
                  name === override.tool
                    ? override.execute
                    : async () => ({ ok: true as const, data: { tool: name } }),
                run: async () => ({ ok: true as const, data: {} }),
              });
            }

            return rebuilt;
          })(),
    now: clock.now,
    validateDraft: { validate: options.validate ?? (async () => []) },
    runLogIdentity: {
      runId: 'run-1',
      requestId: 'run-1',
      userId: 'u1',
      groupId: null,
    },
    telemetry,
  });

  return { loop, events: memory.events, clock };
}

const draft = JSON.stringify({
  days: [
    {
      date: '2026-12-14',
      stops: [
        {
          placeId: 'p1',
          startAt: '2026-12-14T09:00:00+07:00',
          endAt: '2026-12-14T10:00:00+07:00',
          selectedItems: [{ itemId: 'm1', quantity: 1, memberIds: ['u1'] }],
        },
      ],
    },
  ],
});

const call = (name = 'get_weather', args: unknown = {}): ModelResponse => ({
  kind: 'tool-calls',
  calls: [{ id: `c-${name}`, name, arguments: args }],
});

const final = (content = draft): ModelResponse => ({ kind: 'final', content });

const names = (events: readonly TelemetryEvent[]): string[] =>
  events.map((event) => event.eventName);

describe('agent loop spans', () => {
  it('LS-01: a successful run has one terminal event and a full span sequence', async () => {
    const { loop, events } = harness([final()]);

    const result = await loop.run('plan', context);

    expect(result.status).toBe('completed');
    expect(names(events)).toEqual([
      'run.started',
      'model.call.started',
      'model.call.succeeded',
      'validator.passed',
      'run.completed',
    ]);
    // Exactly one terminal event, on the single exit path.
    expect(
      events.filter((event) =>
        [
          'run.completed',
          'run.failed',
          'run.incomplete',
          'run.timed_out',
          'run.stopped_by_limit',
        ].includes(event.eventName),
      ),
    ).toHaveLength(1);
  });

  it('LS-02: every span of one run carries the same correlation ids', async () => {
    const { loop, events } = harness([call(), final()]);

    await loop.run('plan', context);

    expect(events.length).toBeGreaterThan(0);
    expect(events.every((event) => event.runId === 'run-1')).toBe(true);
    expect(events.every((event) => event.requestId === 'run-1')).toBe(true);
    expect(events.every((event) => event.mode === 'agent')).toBe(true);
  });

  it('LS-03: a successful tool call records its real structure verdicts', async () => {
    const { loop, events } = harness([
      call('search_places', { query: 'x' }),
      final(),
    ]);

    await loop.run('plan', context);

    const succeeded = events.find(
      (event) => event.eventName === 'tool.call.succeeded',
    );

    expect(succeeded?.attributes).toEqual({
      tool: 'search_places',
      argumentStructure: 'valid',
      outputStructure: 'valid',
    });
    expect(succeeded?.durationMs).toBe(0);
  });

  it('LS-04: invalid tool arguments are reported as invalid, not as a success', async () => {
    const { loop, events } = harness([
      call('search_places', { wrong: true }),
      final(),
    ]);

    await loop.run('plan', context);

    const failed = events.find(
      (event) => event.eventName === 'tool.call.failed',
    );

    expect(failed?.attributes).toMatchObject({
      tool: 'search_places',
      argumentStructure: 'invalid',
    });
  });

  it('LS-05: an unknown tool name is recorded as UNKNOWN_TOOL, never echoed', async () => {
    const { loop, events } = harness([call('drop table users', {}), final()]);

    await loop.run('plan', context);

    const started = events.find(
      (event) => event.eventName === 'tool.call.started',
    );

    expect(started?.attributes.tool).toBe('UNKNOWN_TOOL');
    expect(JSON.stringify(events)).not.toContain('drop table users');
  });

  it('LS-06: a tool call that throws is a failed span, not a failed run', async () => {
    const { loop, events } = harness([call('get_menu'), final()], {
      executeOverride: {
        tool: 'get_menu',
        execute: async () => {
          throw new Error('boom');
        },
      },
    });

    const result = await loop.run('plan', context);

    // The registry turns the throw into a structured tool error, so the run
    // continues and the model gets a result it can react to.
    expect(result.status).toBe('completed');

    const failed = events.find(
      (event) => event.eventName === 'tool.call.failed',
    );

    expect(failed?.attributes).toMatchObject({
      tool: 'get_menu',
      argumentStructure: 'valid',
      outputStructure: 'valid',
    });
    // The exception's message is not recorded anywhere.
    expect(JSON.stringify(events)).not.toContain('boom');
  });

  it('LS-07: a malformed tool envelope is an invalid output structure', async () => {
    const { loop, events } = harness([call('get_weather'), final()], {
      badEnvelope: true,
    });

    await loop.run('plan', context);

    const failed = events.find(
      (event) => event.eventName === 'tool.call.failed',
    );

    expect(failed?.attributes.outputStructure).toBe('invalid');
  });

  it('LS-08: model spans record the configured model and no credential', async () => {
    const { loop, events } = harness([final()]);

    await loop.run('plan', context);

    const modelEvents = events.filter((event) =>
      event.eventName.startsWith('model.call.'),
    );

    expect(modelEvents).toHaveLength(2);
    expect(modelEvents[0]?.attributes.model).toBe('gemini:fake-model');
    expect(JSON.stringify(events)).not.toContain('AIza');
  });

  it('LS-09: token usage is recorded only when the provider reported it', async () => {
    const withUsage = harness([
      {
        kind: 'final',
        content: draft,
        usage: { promptTokens: 11, completionTokens: 5, totalTokens: 16 },
      },
    ]);

    await withUsage.loop.run('plan', context);

    expect(
      withUsage.events.find(
        (event) => event.eventName === 'model.call.succeeded',
      )?.attributes,
    ).toEqual({
      model: 'gemini:fake-model',
      promptTokens: 11,
      completionTokens: 5,
      totalTokens: 16,
    });

    const withoutUsage = harness([final()]);

    await withoutUsage.loop.run('plan', context);

    // No token fields at all: nothing is estimated to fill them.
    expect(
      withoutUsage.events.find(
        (event) => event.eventName === 'model.call.succeeded',
      )?.attributes,
    ).toEqual({ model: 'gemini:fake-model' });
  });

  it('LS-10: a provider error records a failed model span and a failed run', async () => {
    const { loop, events } = harness([
      { kind: 'error', message: 'The Gemini request failed (UNAVAILABLE).' },
    ]);

    const result = await loop.run('plan', context);

    expect(result.status).toBe('failed');
    expect(names(events)).toContain('model.call.failed');
    expect(events.at(-1)?.eventName).toBe('run.failed');
    // The provider's message is a warning, never a telemetry attribute.
    expect(JSON.stringify(events)).not.toContain('Gemini');
  });

  it('LS-11: the 90-second deadline records a timeout span and a timeout terminal event', async () => {
    const clock = fakeClock();
    // A model that consumes the whole budget, like the existing AL-08 case.
    const slowModel: ModelProvider = {
      id: 'gemini:fake-model',
      complete: async () => {
        clock.advance(AGENT_LIMITS.timeoutMs);

        return call('get_weather');
      },
    };
    const memory = createMemoryTelemetrySink();
    const loop = new AgentLoop({
      model: slowModel,
      registry: registry(),
      now: clock.now,
      validateDraft: { validate: async () => [] },
      telemetry: createTelemetryRecorder({
        sink: memory.sink,
        monotonic: clock.now,
      }),
    });

    const result = await loop.run('plan', context);

    expect(result.limitReached).toBe('TIMEOUT');
    expect(names(memory.events)).toContain('run.timed_out');
    expect(
      memory.events.filter((event) => event.eventName.startsWith('run.')).at(-1)
        ?.eventName,
    ).toBe('run.timed_out');
    // The model call that overran is recorded as a timeout, not a success.
    expect(names(memory.events)).toContain('model.call.timed_out');
    expect(names(memory.events)).not.toContain('model.call.succeeded');
  });

  it('LS-12: the 12-call limit is recorded as the limit that stopped the run', async () => {
    const script = Array.from({ length: AGENT_LIMITS.toolCalls + 1 }, () =>
      call('get_weather'),
    );
    const { loop, events } = harness(script);

    const result = await loop.run('plan', context);

    expect(result.limitReached).toBe('TOOL_CALLS');
    expect(events.at(-1)?.eventName).toBe('run.stopped_by_limit');
    expect(events.at(-1)?.attributes.limit).toBe('TOOL_CALLS');
    expect(
      events.filter((event) => event.eventName === 'tool.call.succeeded'),
    ).toHaveLength(AGENT_LIMITS.toolCalls);
  });

  it('LS-13: repair rounds are recorded, and the budget is still two', async () => {
    // A draft that fails the business validator every time.
    const { loop, events } = harness([final(), final(), final()], {
      validate: async () => ['CLOSED at stop 1: the place is closed'],
    });

    const result = await loop.run('plan', context);

    expect(AGENT_LIMITS.repairRounds).toBe(2);
    expect(result.limitReached).toBe('REPAIR_ROUNDS');
    expect(
      events.filter((event) => event.eventName === 'repair.round.started'),
    ).toHaveLength(2);
    expect(names(events)).toContain('repair.exhausted');
    expect(events.at(-1)?.eventName).toBe('run.stopped_by_limit');
  });

  it('LS-14: a rejected validator records rule codes, never a message', async () => {
    const { loop, events } = harness([final(), final(), final()], {
      validate: async () => [
        'CLOSED at stop 1: the place is closed',
        'OVER_CAP at stop 2 for member m1: too expensive',
      ],
    });

    await loop.run('plan', context);

    const rejected = events.find(
      (event) => event.eventName === 'validator.rejected',
    );

    expect(rejected?.attributes).toEqual({
      ruleCodes: 'CLOSED,OVER_CAP',
      violationCount: 2,
    });
    expect(JSON.stringify(events)).not.toContain('too expensive');
  });

  it('LS-15: a validator that throws is recorded as a rejection, not a pass', async () => {
    const { loop, events } = harness([final(), final(), final()], {
      validate: async () => {
        throw new Error('validator exploded');
      },
    });

    const result = await loop.run('plan', context);

    expect(result.status).toBe('incomplete');
    expect(
      events.find((event) => event.eventName === 'validator.rejected')
        ?.attributes.ruleCodes,
    ).toBe('VALIDATOR');
  });

  it('LS-16: a schema-invalid draft is never reported as validated', async () => {
    const { loop, events } = harness([final('{"days":"not-a-list"}')]);

    const result = await loop.run('plan', context);

    // No draft was ever accepted, so the run is a failure, not an incomplete
    // success: the schema gate is before the validator.
    expect(result.status).toBe('failed');
    expect(result.draft).toBeNull();
    expect(names(events)).not.toContain('validator.passed');
    // The validator never ran, so no validator span claims that it did.
    expect(names(events)).not.toContain('validator.rejected');
    expect(names(events)).toContain('repair.exhausted');
    expect(events.at(-1)?.eventName).toBe('run.stopped_by_limit');
    expect(events.at(-1)?.attributes.limit).toBe('REPAIR_ROUNDS');
  });

  it('LS-17: telemetry never changes the run outcome', async () => {
    const baseline = await harness([call(), final()]).loop.run('plan', context);

    const throwing = new AgentLoop({
      model: fakeModel([call(), final()]).provider,
      registry: registry(),
      now: fakeClock().now,
      validateDraft: { validate: async () => [] },
      telemetry: createTelemetryRecorder({
        sink: () => {
          throw new Error('the sink is broken');
        },
      }),
    });

    const withBrokenTelemetry = await throwing.run('plan', context);

    expect(withBrokenTelemetry.status).toBe(baseline.status);
    expect(withBrokenTelemetry.limitReached).toBe(baseline.limitReached);
    expect(withBrokenTelemetry.toolCalls).toEqual(baseline.toolCalls);
  });

  it('LS-18: without a recorder, nothing is emitted and the run is unchanged', async () => {
    const loop = new AgentLoop({
      model: fakeModel([final()]).provider,
      registry: registry(),
      now: fakeClock().now,
      validateDraft: { validate: async () => [] },
    });

    const result = await loop.run('plan', context);

    expect(result.status).toBe('completed');
  });
});
