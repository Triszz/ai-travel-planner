/**
 * Retry identity, cumulative durable budget, and replay evidence for
 * `PlanningRunService` (T-PB-TRI-PHASE-1).
 *
 * Uses real production composition (`buildAgentLoop` with `production`), the
 * real `RepositoryBudgetLedger`, and the in-memory durable repository adapter.
 * No database, real model or provider key is used.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LEDGER_LEASE } from '../../candidate-workflow/persistence.types.js';
import {
  createCandidateWorkflowMemoryStore,
  InMemoryBudgetPersistenceRepository,
  InMemoryIdempotencyRepository,
} from '../../candidate-workflow/repositories/in-memory/in-memory-candidate-workflow.repositories.js';
import { InMemoryGroupStore } from '../../groups/in-memory-group.store.js';
import {
  buildTestOpeningHours,
  InMemoryPlaceRepository,
} from '../../places/repositories/in-memory/in-memory-place.repository.js';
import { InMemoryPlanningRunRepository } from '../../planning-runs/in-memory-planning-run.repository.js';
import { createTelemetryRecorder } from '../../observability/recorder.js';
import {
  createSpendLedger,
  type SpendLedger,
} from '../../observability/spend-cap.js';
import type { TelemetryEvent } from '../../observability/event.js';
import { buildAgentLoop, type AgentDependencies } from './agent.composition.js';
import type { AgentLoop } from '../loop/agent-loop.js';
import type { PlanningRunInput } from './planning-run.request.js';
import { PlanningRunService } from './planning-run.service.js';
import type {
  ModelProvider,
  ModelRequest,
  ModelResponse,
} from '../port/model-provider.js';
import type { AgentReferenceData } from './reference-data.js';
import type { PlaceWithMenu } from '../../places/repositories/place.repository.js';
import type { MemberProfileRepository } from '../../profile/member-profile.repository.js';
import type { CheckInRepository } from '../../check-ins/check-in.repository.js';
import type { PlanValidator } from '../../plans/domain/plan-validator.js';

const input: PlanningRunInput = {
  prompt: 'Collect places',
  date: '2026-12-14',
  groupId: null,
  hoursFrom: '09:00',
  hoursTo: '17:00',
  startingPoint: 'p001',
  amountVnd: 200_000,
};

/**
 * The shortest valid collection draft: eight tool-grounded candidates with
 * exact participant-alias coverage for the single-member test fixtures.
 */
const FINAL_DRAFT = JSON.stringify({
  candidates: Array.from({ length: 8 }, (_, index) => ({
    placeId: `p00${index + 1}`,
    scores: { me: 8 },
    reasoning: { me: 'collected' },
  })),
});

/**
 * An endless sequence of `search_places` tool calls. The last scripted item
 * repeats, so the run continues until the authoritative durable budget
 * (tool calls, repair rounds or active duration) stops it.
 */
/**
 * Endless `search_places` tool calls until the authoritative durable tool-call
 * budget stops the run. The last scripted item repeats. A valid final draft is
 * appended only when a test needs a completed run.
 */
function toolCalls(n: number, finalDraft?: string): ModelResponse[] {
  const script: ModelResponse[] = [];
  for (let i = 1; i <= n; i += 1) {
    script.push({
      kind: 'tool-calls',
      calls: [{ id: `call-${i}`, name: 'search_places', arguments: {} }],
    });
  }
  if (finalDraft !== undefined) {
    script.push({ kind: 'final', content: finalDraft });
  }
  return script;
}

function scriptedModel(script: readonly ModelResponse[], cycleScript = false) {
  const requests: ModelRequest[] = [];
  let index = 0;
  const provider: ModelProvider = {
    id: 'fixture-retry-model',
    complete: async (request) => {
      requests.push(request);
      const next = cycleScript
        ? script[index % script.length]!
        : (script[index] ?? script[script.length - 1]!);
      index += 1;
      return next;
    },
  };
  return { provider, requests, calls: () => index };
}

interface HarnessOptions {
  readonly clock?: () => number;
  readonly failLedgerOpen?: boolean;
  readonly cycleScript?: boolean;
}

function retryHarness(
  script: readonly ModelResponse[],
  options: HarnessOptions = {},
) {
  const store = createCandidateWorkflowMemoryStore();
  const repository = new InMemoryBudgetPersistenceRepository(store);
  const idempotency = new InMemoryIdempotencyRepository(store);
  const runs = new InMemoryPlanningRunRepository();
  const events: TelemetryEvent[] = [];
  const telemetry = createTelemetryRecorder({
    sink: (event) => events.push(event),
  });
  const model = scriptedModel(script, options.cycleScript);
  const uncappedSpend = createSpendLedger({
    capMicros: 0,
    currency: 'USD',
    whenCostUnknown: 'allow',
    source: 'retry-test',
  });
  const now = options.clock ?? (() => Date.now());
  let workerIndex = 0;

  const DateAt = Date;
  class ControlledDate extends DateAt {
    constructor(...args: [] | [number | string | Date]) {
      if (args.length === 0) {
        super(now());
      } else {
        super(...(args as [number | string | Date]));
      }
    }

    static now(): number {
      return now();
    }
  }
  if (options.clock !== undefined) {
    vi.stubGlobal('Date', ControlledDate);
  }

  const deps: AgentDependencies = {
    places: new InMemoryPlaceRepository(
      Array.from({ length: 12 }, (_, index): PlaceWithMenu => {
        const placeId = `p00${index + 1}`;
        return {
          id: placeId,
          name: `Place ${placeId}`,
          nameEn: null,
          category: 'museum',
          categoryVi: 'B?o t?ng',
          district: 'Qu?n 3',
          address: '28 Vo Van Tan',
          lat: 10.7795,
          lon: 106.692,
          coordPrecision: 'poi',
          description: 'Fixture place',
          indoorOutdoor: 'indoor',
          ticketPriceVnd: 60_000,
          priceLevel: 2,
          typicalDurationMin: 120,
          openingHours: buildTestOpeningHours({
            mon: [{ startMinute: 540, endMinute: 1020 }],
          }),
          openingHoursNote: null,
          interests: ['history'],
          sources: [],
          menuItems: [
            {
              itemId: `${placeId}-ticket`,
              placeId,
              name: 'Ticket',
              kind: 'ticket',
              priceVnd: 60_000,
            },
          ],
        };
      }),
    ),
    groups: new InMemoryGroupStore(),
    validator: {} as PlanValidator,
    model: model.provider,
    referenceData: async (): Promise<AgentReferenceData> => ({
      travelMatrix: null,
      weather: null,
    }),
    now,
    profiles: {
      findInterests: async () => [],
    } as unknown as MemberProfileRepository,
    checkIns: { list: async () => [] } as unknown as CheckInRepository,
  };

  const budgetRepository =
    options.failLedgerOpen === true
      ? ({
          getOrCreateAccount: async () => {
            throw new Error('database unavailable');
          },
          createAttempt: async () => {
            throw new Error('database unavailable');
          },
          nextCollectionAttempt: async () => 1,
        } as unknown as InMemoryBudgetPersistenceRepository)
      : repository;

  // Same wiring as AGENT_LOOP_FOR in agent.module.ts.
  const loopFor = (
    groupId: string | null,
    identity?: {
      readonly runId: string;
      readonly requestId: string;
      readonly userId: string;
      readonly groupId: string | null;
    },
    execution?: {
      readonly stage: 'COLLECTION' | 'SCHEDULE';
      readonly attempt: number;
      readonly workerId?: string;
      readonly collection?: boolean;
      readonly activeAliases?: readonly string[];
    },
  ): Promise<AgentLoop> =>
    Promise.resolve(
      buildAgentLoop(deps, groupId, {
        ...(identity === undefined ? {} : { runLogIdentity: identity }),
        telemetry,
        production: {
          budgetRepository,
          nextWorkerId: () => `worker-${++workerIndex}`,
          execution,
        },
      }),
    ).then((loop) => {
      // The retry budget under test is the durable C2-B ledger, not the
      // unrelated process-local USD spend cap.
      (loop as unknown as { spendLedger: SpendLedger }).spendLedger =
        uncappedSpend;
      return loop;
    });

  const service = new PlanningRunService({
    groups: deps.groups,
    runs,
    loopFor,
    referenceData: deps.referenceData,
    budgetRepository,
    idempotency,
    nextWorkerId: () => `worker-${++workerIndex}`,
    now,
    telemetry,
  });

  return { service, repository, idempotency, runs, events, model, store };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('T-PB-TRI-PHASE-1 retry identity and cumulative durable budget', () => {
  it('same completed Idempotency-Key reuses one server-owned logicalRunId and one COLLECTION attempt', async () => {
    const h = retryHarness(toolCalls(1, FINAL_DRAFT));
    const key = 'retry-key-1';

    const first = await h.service.run('u1', input, { idempotencyKey: key });
    expect(first.status).toBe('completed');
    const firstSnapshot = await h.repository.snapshot(first.runId);
    expect(firstSnapshot?.account.toolCallsUsed).toBe(1);

    // A retry of the same logical request replays the exact same run id
    // without allocating a second COLLECTION attempt or a second BudgetAccount.
    const retry = await h.service.run('u1', input, { idempotencyKey: key });
    expect(retry.runId).toBe(first.runId);
    const retrySnapshot = await h.repository.snapshot(retry.runId);
    expect(retrySnapshot?.account.toolCallsUsed).toBe(1);

    // The completed run has exactly one durable COLLECTION attempt row.
    const attempts = [...h.store.attempts.values()]
      .filter((a) => a.logicalRunId === first.runId && a.stage === 'COLLECTION')
      .map((a) => a.attempt);
    expect(attempts).toEqual([1]);
  });

  it('distinct Idempotency-Keys are isolated', async () => {
    const h = retryHarness(toolCalls(1, FINAL_DRAFT), { cycleScript: true });
    const a = await h.service.run('u1', input, { idempotencyKey: 'key-a' });
    const b = await h.service.run('u1', input, { idempotencyKey: 'key-b' });

    expect(a.runId).not.toBe(b.runId);
    const snapshots = await Promise.all(
      [a.runId, b.runId].map((id) => h.repository.snapshot(id)),
    );
    expect(snapshots.every((s) => s?.account.toolCallsUsed === 1)).toBe(true);
  });

  it('reusing an Idempotency-Key with a different payload is rejected with 409', async () => {
    const h = retryHarness(toolCalls(1, FINAL_DRAFT));
    await h.service.run('u1', input, { idempotencyKey: 'key-conflict' });

    await expect(
      h.service.run(
        'u1',
        { ...input, prompt: 'Different prompt' },
        { idempotencyKey: 'key-conflict' },
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
  });

  it('invalid Idempotency-Key is rejected before any run work', async () => {
    const h = retryHarness(toolCalls(1, FINAL_DRAFT));
    await expect(
      h.service.run('u1', input, { idempotencyKey: 'bad\nkey' }),
    ).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_IDEMPOTENCY_KEY',
    });
    expect(h.model.calls()).toBe(0);
  });

  it('completed same-key replay returns the stored response with zero new model or ledger work', async () => {
    // A final response ends the first run without exhausting its durable
    // budget, so the claim completes and the identical retry is a cached replay.
    const h = retryHarness([
      {
        kind: 'tool-calls',
        calls: [{ id: 'call-1', name: 'search_places', arguments: {} }],
      },
      { kind: 'final', content: FINAL_DRAFT },
    ]);
    const first = await h.service.run('u1', input, {
      idempotencyKey: 'key-replay',
    });
    expect(first.replayed).toBeUndefined();
    const callsAfterFirst = h.model.calls();

    const replay = await h.service.run('u1', input, {
      idempotencyKey: 'key-replay',
    });
    expect(replay.runId).toBe(first.runId);
    expect(replay.replayed).toBe(true);
    expect(h.model.calls()).toBe(callsAfterFirst);
    expect(
      (await h.repository.snapshot(first.runId))?.account.toolCallsUsed,
    ).toBe(1);
  });

  it('concurrent same-key retries cannot both acquire valid ownership or double-spend', async () => {
    const h = retryHarness(toolCalls(1, FINAL_DRAFT));
    const originalClaim = h.idempotency.claim.bind(h.idempotency);
    let claims = 0;
    (h.idempotency as unknown as { claim: typeof originalClaim }).claim =
      async (arg) => {
        claims += 1;
        if (claims === 1)
          await new Promise((resolve) => setTimeout(resolve, 15));
        return originalClaim(arg);
      };
    const originalNextAttempt = h.repository.nextCollectionAttempt.bind(
      h.repository,
    );
    let attempts = 0;
    (
      h.repository as unknown as {
        nextCollectionAttempt: typeof originalNextAttempt;
      }
    ).nextCollectionAttempt = async (arg) => {
      attempts += 1;
      if (attempts === 1)
        await new Promise((resolve) => setTimeout(resolve, 15));
      return originalNextAttempt(arg);
    };
    const results = await Promise.allSettled([
      h.service.run('u1', input, { idempotencyKey: 'key-concurrent' }),
      h.service.run('u1', input, { idempotencyKey: 'key-concurrent' }),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const winner = (fulfilled[0] as PromiseFulfilledResult<{ runId: string }>)
      .value;
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      status: 409,
      code: 'IDEMPOTENCY_IN_PROGRESS',
    });
    const durablySpentToolCalls = (await h.repository.snapshot(winner.runId))
      ?.account.toolCallsUsed;
    expect(durablySpentToolCalls).toBe(1);
    expect([...h.store.idempotency.values()]).toHaveLength(1);
  });

  it('expired attempt lease allows takeover with monotonic attempt and cumulative repair/duration budgets', async () => {
    let clockMs = 1_000;
    const h = retryHarness(
      [
        {
          kind: 'tool-calls',
          calls: [{ id: 'call-1', name: 'search_places', arguments: {} }],
        },
        { kind: 'final', content: 'not-json' },
        { kind: 'final', content: 'not-json' },
        { kind: 'final', content: FINAL_DRAFT },
        {
          kind: 'tool-calls',
          calls: [{ id: 'call-2', name: 'search_places', arguments: {} }],
        },
        { kind: 'final', content: FINAL_DRAFT },
      ],
      { clock: () => clockMs },
    );
    const key = 'key-expired';

    const first = await h.service.run('u1', input, { idempotencyKey: key });
    const before = await h.repository.snapshot(first.runId);
    // The first two invalid responses exhaust the durable 2-repair budget
    // before the valid final draft; the takeover attempt then produces a
    // grounded draft without further repairs.
    const scope = JSON.stringify(['u1', 'POST /api/v1/planning-runs', key]);
    const row = h.store.idempotency.get(scope)!;
    row.status = 'in-progress';
    row.resultRef = null;
    row.leaseExpiresAt = new Date(clockMs);

    clockMs += LEDGER_LEASE.LEASE_MS + 1;
    const retry = await h.service.run('u1', input, { idempotencyKey: key });
    expect(retry.runId).toBe(first.runId);
    const after = await h.repository.snapshot(retry.runId);
    expect(after?.account.toolCallsUsed).toBeGreaterThanOrEqual(
      before?.account.toolCallsUsed ?? 0,
    );
    expect(after?.account.repairRoundsUsed).toBeGreaterThanOrEqual(2);
    expect(after?.account.repairRoundsUsed).toBeLessThanOrEqual(
      before?.account.repairRoundsUsed ?? 0,
    );
    const attempts = [...h.store.attempts.values()]
      .filter((a) => a.logicalRunId === first.runId)
      .map((a) => a.attempt);
    expect(Math.max(...attempts)).toBeGreaterThan(1);
  });

  it('ledger initialization failure does not emit duplicate run.failed telemetry', async () => {
    const h = retryHarness(toolCalls(1, FINAL_DRAFT), { failLedgerOpen: true });
    await expect(
      h.service.run('u1', input, { idempotencyKey: 'key-ledger-down' }),
    ).rejects.toMatchObject({
      status: 503,
      code: 'DURABLE_LEDGER_UNAVAILABLE',
    });
    expect(h.model.calls()).toBe(0);
    const failures = h.events.filter(
      (e) => e.eventName === 'run.failed' && e.errorCode === 'LEDGER_REJECTED',
    );
    expect(failures).toHaveLength(1);
  });

  it('a provider failure throws 502 AGENT_RUN_FAILED and replays the same failure', async () => {
    const h = retryHarness([
      { kind: 'error', message: 'The Gemini request failed (UNAVAILABLE).' },
    ]);
    const key = 'key-provider-failure';

    await expect(
      h.service.run('u1', input, { idempotencyKey: key }),
    ).rejects.toMatchObject({
      status: 502,
      type: 'agent-run-failed',
      code: 'AGENT_RUN_FAILED',
      title: 'Bad Gateway',
    });

    const scope = JSON.stringify(['u1', 'POST /api/v1/planning-runs', key]);
    expect(h.store.idempotency.get(scope)).toMatchObject({
      status: 'completed',
      responseStatus: 502,
    });
    expect(JSON.stringify(h.store.idempotency.get(scope))).not.toContain(
      'UNAVAILABLE',
    );

    // The same key replays the recorded failure; a provider failure is never
    // turned into a successful empty plan on retry either.
    await expect(
      h.service.run('u1', input, { idempotencyKey: key }),
    ).rejects.toMatchObject({
      status: 502,
      code: 'AGENT_RUN_FAILED',
    });
    expect(h.model.calls()).toBe(1);
  });
});
