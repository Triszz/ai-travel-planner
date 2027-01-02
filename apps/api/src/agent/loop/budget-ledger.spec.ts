import { describe, expect, it, vi } from 'vitest';

import {
  BUDGET_LIMITS,
  LEDGER_LEASE,
  WorkerFenceError,
} from '../../candidate-workflow/persistence.types.js';
import {
  createCandidateWorkflowMemoryStore,
  InMemoryBudgetPersistenceRepository,
} from '../../candidate-workflow/repositories/in-memory/in-memory-candidate-workflow.repositories.js';
import { createTelemetryRecorder } from '../../observability/recorder.js';
import {
  createSpendLedger,
  type SpendLedger,
} from '../../observability/spend-cap.js';
import type {
  ModelProvider,
  ModelRequest,
  ModelResponse,
} from '../port/model-provider.js';
import { ToolRegistry } from '../tools/registry.js';
import { AgentLoop } from './agent-loop.js';
import { RepositoryBudgetLedger } from './budget-ledger.js';

const context = { userId: 'u1', groupId: null };
const uuid = () => crypto.randomUUID();
const uncappedUsd = (): SpendLedger =>
  createSpendLedger({
    capMicros: 0,
    currency: 'USD',
    whenCostUnknown: 'allow',
    source: 'test',
  });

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

/** Deterministic wall clock shared by AgentLoop and the in-memory repository. */
function controlledClock(start = 1_000) {
  const initialWall = start;
  let offset = 0;
  return {
    now: () => initialWall + offset,
    advance: (ms: number) => {
      offset += ms;
    },
    setDateNow: () => {
      vi.stubGlobal(
        'Date',
        class extends Date {
          constructor(...args: any[]) {
            if (args.length === 0) {
              super(initialWall + offset);
            } else {
              super(...(args as ConstructorParameters<typeof Date>));
            }
          }
          static now() {
            return initialWall + offset;
          }
        },
      );
    },
    restore: () => vi.unstubAllGlobals(),
  };
}

function toolCall(id = uuid()) {
  return {
    kind: 'tool-calls' as const,
    calls: [{ id, name: 'get_weather', arguments: {} }],
  };
}

function final(content = validDraft) {
  return { kind: 'final' as const, content };
}

function fakeModel(script: ModelResponse[] = []) {
  const requests: ModelRequest[] = [];
  let index = 0;
  const provider: ModelProvider = {
    id: 'fixture-model',
    complete: async (request) => {
      requests.push(request);
      const next = script[index] ?? final();
      index += 1;
      return next;
    },
  };
  return { provider, requests, calls: () => index };
}

function registry(
  options: {
    fail?: boolean;
    delayMs?: number;
    clock?: ReturnType<typeof controlledClock>;
    neverResolve?: boolean;
  } = {},
) {
  const r = new ToolRegistry();
  const executed: string[] = [];
  r.register({
    name: 'get_weather',
    description: 'test tool',
    arguments: {},
    parse: () => ({ ok: true as const, value: {} }),
    execute: async () => {
      executed.push('get_weather');
      if (options.delayMs && options.clock) {
        options.clock.advance(options.delayMs);
      }
      if (options.neverResolve) {
        return await new Promise<never>(() => undefined);
      }

      return options.fail === true
        ? ({ ok: false as const, code: 'NO_DATA', message: 'no data' } as const)
        : ({ ok: true as const, data: { ok: true } } as const);
    },
    run: async () => ({ ok: true as const, data: {} }),
  });
  return { registry: r, executed };
}

interface HarnessOptions {
  readonly logicalRunId?: string;
  readonly clock?: ReturnType<typeof controlledClock>;
  readonly repository?: InMemoryBudgetPersistenceRepository;
  readonly stage?: 'COLLECTION' | 'SCHEDULE';
  readonly attempt?: number;
  readonly workerId?: string;
  readonly validate?: () => Promise<string[]>;
  readonly registryOptions?: Parameters<typeof registry>[0];
  readonly onToolCall?: (call: any) => void;
  readonly onRunLogged?: (entry: any) => void;
  readonly telemetry?: ReturnType<typeof createTelemetryRecorder>;
  readonly remainingDurationMs?: () => number;
  readonly spendLedger?: SpendLedger;
  readonly ledgerOverride?: (ledger: RepositoryBudgetLedger) => any;
}

async function harness(
  script: ModelResponse[] = [],
  options: HarnessOptions = {},
) {
  const clock = options.clock ?? controlledClock();
  clock.setDateNow();
  const repository =
    options.repository ??
    new InMemoryBudgetPersistenceRepository(
      createCandidateWorkflowMemoryStore(),
    );
  const logicalRunId = options.logicalRunId ?? 'logical-1';
  const stage = options.stage ?? 'COLLECTION';
  const attempt = options.attempt ?? 0;
  const workerId = options.workerId ?? 'worker-1';
  const ledger = await RepositoryBudgetLedger.open({
    repository,
    logicalRunId,
    stage,
    attempt,
    workerId,
    now: clock.now,
  });
  const model = fakeModel(script);
  const tools = registry({ ...options.registryOptions, clock });
  const agent = new AgentLoop({
    model: model.provider,
    registry: tools.registry,
    now: clock.now,
    validateDraft: {
      validate: options.validate ?? (async () => []),
    },
    spendLedger: options.spendLedger ?? uncappedUsd(),
    budgetLedger: options.ledgerOverride
      ? options.ledgerOverride(ledger)
      : ledger,
    initialBudget: ledger.initialBudget,
    remainingDurationMs:
      options.remainingDurationMs ?? ledger.remainingDurationMs.bind(ledger),
    ...(options.onToolCall === undefined
      ? {}
      : { onToolCall: options.onToolCall }),
    ...(options.onRunLogged === undefined
      ? {}
      : { onRunLogged: options.onRunLogged }),
    ...(options.telemetry === undefined
      ? {}
      : { telemetry: options.telemetry }),
  });
  return {
    agent,
    ledger,
    repository,
    model,
    tools,
    clock,
    logicalRunId,
    workerId,
  };
}

describe('C3-1 BudgetLedger port and durable AgentLoop mode', () => {
  it('A1: two sequential stages share one logical tool-call budget; call 13 is never dispatched', async () => {
    const repository = new InMemoryBudgetPersistenceRepository(
      createCandidateWorkflowMemoryStore(),
    );
    const stage1 = await harness(
      Array.from({ length: BUDGET_LIMITS.MAX_TOOL_CALLS }, () => toolCall()),
      { repository, stage: 'COLLECTION' },
    );
    const r1 = await stage1.agent.run('plan', context);
    expect(r1.status).toBe('completed');
    expect(stage1.tools.executed).toHaveLength(12);

    const stage2 = await harness([toolCall()], {
      repository,
      stage: 'SCHEDULE',
      attempt: 1,
    });
    const r2 = await stage2.agent.run('confirm', context);
    expect(r2.limitReached).toBe('TOOL_CALLS');
    expect(stage2.tools.executed).toHaveLength(0);
    expect(stage2.model.requests).toHaveLength(1);
    expect(r2.toolCalls).toHaveLength(0);
    expect(
      (await repository.snapshot('logical-1'))?.account.toolCallsUsed,
    ).toBe(12);
  });

  it('A2: exactly 12 calls execute inside one stage, and the 13th is rejected before dispatch', async () => {
    const h = await harness(
      Array.from({ length: BUDGET_LIMITS.MAX_TOOL_CALLS + 1 }, () =>
        toolCall(),
      ),
    );
    const result = await h.agent.run('plan', context);
    expect(result.limitReached).toBe('TOOL_CALLS');
    expect(h.tools.executed).toHaveLength(12);
    expect(result.toolCalls).toHaveLength(12);
    expect(h.model.calls()).toBe(13);
  });

  it('B1: two stages share one repair budget; the third repair is never requested', async () => {
    const repository = new InMemoryBudgetPersistenceRepository(
      createCandidateWorkflowMemoryStore(),
    );
    const failing = async () => ['CLOSED at stop 1: place is closed'];
    const stage1 = await harness([final(), final(), final()], {
      repository,
      stage: 'COLLECTION',
      validate: failing,
    });
    const r1 = await stage1.agent.run('plan', context);
    expect(r1.limitReached).toBe('REPAIR_ROUNDS');
    expect(r1.repairRounds).toBe(2);
    expect(stage1.model.calls()).toBe(3);

    const stage2 = await harness([final(), final()], {
      repository,
      stage: 'SCHEDULE',
      attempt: 1,
      validate: failing,
    });
    const r2 = await stage2.agent.run('confirm', context);
    expect(r2.limitReached).toBe('REPAIR_ROUNDS');
    expect(r2.repairRounds).toBe(0);
    expect(stage2.model.requests).toHaveLength(1);
    expect(
      (await repository.snapshot('logical-1'))?.account.repairRoundsUsed,
    ).toBe(2);
  });

  it('B2: duplicate repair operation replay does not double-charge', async () => {
    const h = await harness([final()], {
      validate: async () => ['CLOSED at stop 1: place is closed'],
    });
    const op = `repair-${h.ledger.logicalRunId}-1`;
    expect(await h.ledger.incrementRepairRound({ operationId: op })).toBe(
      'accepted',
    );
    expect(await h.ledger.incrementRepairRound({ operationId: op })).toBe(
      'duplicate',
    );
    expect(
      (await h.repository.snapshot('logical-1'))?.account.repairRoundsUsed,
    ).toBe(1);
  });

  it('C1: human wait between stages does not consume active duration; cumulative active ms is enforced', async () => {
    const repository = new InMemoryBudgetPersistenceRepository(
      createCandidateWorkflowMemoryStore(),
    );
    const clock = controlledClock();
    const stage1 = await harness([toolCall(), final()], {
      repository,
      clock,
      stage: 'COLLECTION',
      registryOptions: { delayMs: 30_000, clock },
    });
    const r1 = await stage1.agent.run('plan', context);
    expect(r1.status).toBe('completed');
    const afterStage1 = await repository.snapshot('logical-1');
    expect(afterStage1?.account.activeMsUsed).toBe(30_000);

    // Long human confirmation wait: account activeMsUsed must stay frozen.
    clock.advance(60 * 60 * 1000);
    const afterWait = await repository.snapshot('logical-1');
    expect(afterWait?.account.activeMsUsed).toBe(30_000);

    const stage2 = await harness([toolCall(), toolCall(), final()], {
      repository,
      clock,
      stage: 'SCHEDULE',
      attempt: 1,
      registryOptions: { delayMs: 30_000, clock },
    });
    const r2 = await stage2.agent.run('confirm', context);
    expect(r2.limitReached).toBe('TIMEOUT');
    const afterStage2 = await repository.snapshot('logical-1');
    expect(afterStage2?.account.activeMsUsed).toBe(60_000);
    expect(afterStage2?.remainingActiveMs).toBe(
      BUDGET_LIMITS.MAX_ACTIVE_MS - 60_000,
    );
  });

  it('C2: remainingDurationMs bounds execution and a late tool response cannot complete the run', async () => {
    const clock = controlledClock();
    clock.setDateNow();
    let resolveTool: ((v: any) => void) | undefined;
    const r = new ToolRegistry();
    r.register({
      name: 'get_weather',
      description: 'test',
      arguments: {},
      parse: () => ({ ok: true as const, value: {} }),
      execute: () =>
        new Promise((resolve) => {
          resolveTool = resolve;
        }),
      run: async () => ({ ok: true as const, data: {} }),
    });
    const model = fakeModel([toolCall(), final()]);
    const repository = new InMemoryBudgetPersistenceRepository(
      createCandidateWorkflowMemoryStore(),
    );
    const ledger = await RepositoryBudgetLedger.open({
      repository,
      logicalRunId: 'late-1',
      stage: 'COLLECTION',
      attempt: 0,
      workerId: 'worker-1',
      now: clock.now,
    });
    const agent = new AgentLoop({
      model: model.provider,
      registry: r,
      now: clock.now,
      validateDraft: { validate: async () => [] },
      spendLedger: uncappedUsd(),
      budgetLedger: ledger,
      remainingDurationMs: () => 1_000,
    });
    const promise = agent.run('plan', context);
    await vi.waitFor(() => expect(resolveTool).toBeDefined());
    clock.advance(1_001);
    const result = await promise;
    resolveTool?.({ ok: true as const, data: { late: true } });
    expect(result.limitReached).toBe('TIMEOUT');
    expect(model.calls()).toBe(1);
    clock.restore();
  });

  it('D1: failed and timed-out operations are charged exactly once per reservation', async () => {
    const repository = new InMemoryBudgetPersistenceRepository(
      createCandidateWorkflowMemoryStore(),
    );
    const failedClock = controlledClock();
    const failed = await harness([toolCall(), final()], {
      repository,
      logicalRunId: 'outcomes-1',
      clock: failedClock,
      registryOptions: { fail: true, delayMs: 300, clock: failedClock },
    });
    const r1 = await failed.agent.run('plan', context);
    expect(r1.status).toBe('completed');
    expect(
      (await repository.snapshot('outcomes-1'))?.account.toolCallsUsed,
    ).toBe(1);
    expect(
      (await repository.snapshot('outcomes-1'))?.account.activeMsUsed,
    ).toBe(300);

    // A late tool response cannot be accepted after the active deadline.
    const timedClock = controlledClock(100_000);
    const timed = await harness([toolCall()], {
      repository,
      logicalRunId: 'outcomes-1',
      stage: 'SCHEDULE',
      attempt: 1,
      clock: timedClock,
      registryOptions: { neverResolve: true, clock: timedClock },
      remainingDurationMs: () => 1_000,
    });
    const promise = timed.agent.run('confirm', context);
    await vi.waitFor(() => expect(timed.tools.executed).toHaveLength(1));
    timedClock.advance(1_001);
    const r2 = await promise;
    expect(r2.limitReached).toBe('TIMEOUT');
    const snap = await repository.snapshot('outcomes-1');
    expect(snap?.account.toolCallsUsed).toBe(2);
    expect(snap?.account.activeMsUsed).toBe(1_300);
  }, 10_000);

  it('D2: identical finalization replay does not double-charge; all outcomes settle once', async () => {
    const repository = new InMemoryBudgetPersistenceRepository(
      createCandidateWorkflowMemoryStore(),
    );
    const ledger = await RepositoryBudgetLedger.open({
      repository,
      logicalRunId: 'fence-1',
      stage: 'COLLECTION',
      attempt: 0,
      workerId: 'worker-1',
    });
    const lease = await ledger.reserveToolCall({ reservedMs: 1_000 });
    await ledger.finalizeReservation({
      reservationId: lease.reservationId,
      outcome: 'success',
      actualMs: 100,
    });
    await ledger.finalizeReservation({
      reservationId: lease.reservationId,
      outcome: 'success',
      actualMs: 100,
    });
    expect((await repository.snapshot('fence-1'))?.account.toolCallsUsed).toBe(
      1,
    );
    expect((await repository.snapshot('fence-1'))?.account.activeMsUsed).toBe(
      100,
    );
  });

  it('D3: worker fencing propagates as WORKER_FENCED without dispatching a tool', async () => {
    const repository = new InMemoryBudgetPersistenceRepository(
      createCandidateWorkflowMemoryStore(),
    );
    const clock = controlledClock();
    const ledger = await RepositoryBudgetLedger.open({
      repository,
      logicalRunId: 'fence-2',
      stage: 'COLLECTION',
      attempt: 0,
      workerId: 'worker-1',
    });
    const tools = registry({ clock });
    const model = fakeModel([toolCall()]);
    const agent = new AgentLoop({
      model: model.provider,
      registry: tools.registry,
      now: clock.now,
      validateDraft: { validate: async () => [] },
      spendLedger: uncappedUsd(),
      budgetLedger: Object.assign(Object.create(ledger), {
        reserveExecutionWindow: async () => {
          throw new WorkerFenceError('stale lease');
        },
      }),
    });
    const result = await agent.run('plan', context);
    expect(result.limitReached).toBe('WORKER_FENCED');
    expect(tools.executed).toHaveLength(0);
    expect(model.calls()).toBe(0);
  });

  it('D4: a stale worker cannot take over an active attempt; expired lease charges conservatively', async () => {
    const repository = new InMemoryBudgetPersistenceRepository(
      createCandidateWorkflowMemoryStore(),
    );
    const ledger = await RepositoryBudgetLedger.open({
      repository,
      logicalRunId: 'lease-1',
      stage: 'COLLECTION',
      attempt: 0,
      workerId: 'worker-1',
    });
    const lease = await ledger.reserveToolCall({ reservedMs: 3_000 });
    expect(lease.limit).toBeNull();
    expect(LEDGER_LEASE.LEASE_MS).toBe(75_000);

    await expect(
      RepositoryBudgetLedger.open({
        repository,
        logicalRunId: 'lease-1',
        stage: 'COLLECTION',
        attempt: 1,
        workerId: 'worker-2',
      }),
    ).rejects.toBeInstanceOf(WorkerFenceError);

    // Jump wall clock past the lease: reserveToolCall triggers lazy recovery.
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(Date.now() + LEDGER_LEASE.LEASE_MS + 1));
      const recovered = await repository.snapshot('lease-1');
      expect(recovered?.account.activeMsUsed).toBe(3_000);
      expect(recovered?.account.toolCallsUsed).toBe(1);
      await expect(
        ledger.finalizeReservation({
          reservationId: lease.reservationId,
          outcome: 'interrupted',
          actualMs: 3_000,
        }),
      ).rejects.toBeInstanceOf(WorkerFenceError);
    } finally {
      vi.useRealTimers();
    }
  });

  it('D5: ledger errors other than fencing map to LEDGER_REJECTED', async () => {
    const repository = new InMemoryBudgetPersistenceRepository(
      createCandidateWorkflowMemoryStore(),
    );
    const clock = controlledClock();
    const ledger = await RepositoryBudgetLedger.open({
      repository,
      logicalRunId: 'reject-1',
      stage: 'COLLECTION',
      attempt: 0,
      workerId: 'worker-1',
    });
    const tools = registry();
    const model = fakeModel([toolCall()]);
    const agent = new AgentLoop({
      model: model.provider,
      registry: tools.registry,
      now: clock.now,
      validateDraft: { validate: async () => [] },
      spendLedger: uncappedUsd(),
      budgetLedger: Object.assign(Object.create(ledger), {
        reserveToolCall: async () => {
          throw new Error('ledger unavailable');
        },
      }),
    });
    const result = await agent.run('plan', context);
    expect(result.limitReached).toBe('LEDGER_REJECTED');
    expect(tools.executed).toHaveLength(0);
  });

  it('E1: observer replacement, removal and throwing never change budget enforcement', async () => {
    const script = Array.from(
      { length: BUDGET_LIMITS.MAX_TOOL_CALLS + 1 },
      () => toolCall(),
    );

    const baseline = await harness(script);
    const r0 = await baseline.agent.run('plan', context);

    const throwingObserver = await harness(script, {
      onToolCall: () => {
        throw new Error('observer exploded');
      },
      onRunLogged: () => {
        throw new Error('log exploded');
      },
      telemetry: createTelemetryRecorder({
        sink: () => {
          throw new Error('telemetry exploded');
        },
      }),
    });
    const r1 = await throwingObserver.agent.run('plan', context);

    expect(r1.limitReached).toBe('TOOL_CALLS');
    expect(r1.limitReached).toBe(r0.limitReached);
    expect(r1.toolCalls).toHaveLength(12);
    expect(throwingObserver.tools.executed).toHaveLength(12);
  });

  it('F1: legacy mode preserves AGENT_LIMITS and USD spend cap separation', async () => {
    const tools = registry();
    const model = fakeModel([toolCall(), final()]);
    const cappedUsd = createSpendLedger({
      capMicros: 1,
      currency: 'USD',
      whenCostUnknown: 'refuse',
      source: 'test',
    });
    const agent = new AgentLoop({
      model: model.provider,
      registry: tools.registry,
      now: controlledClock().now,
      validateDraft: { validate: async () => [] },
      spendLedger: cappedUsd,
    });
    const result = await agent.run('plan', context);
    expect(result.limitReached).toBe('SPEND_CAP');
    expect(tools.executed).toHaveLength(0);
  });
});
