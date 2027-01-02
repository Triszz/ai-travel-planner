/**
 * Task 39 (T-PB-CI-F4-FAIL-CLOSED-AND-ALIAS-FIX-39): DB-free regression tests
 * proving that `PlanningRunService` fails closed with HTTP 502
 * `AGENT_RUN_FAILED` for every `failed + null draft` result, caches that exact
 * canonical problem for idempotent replay, and preserves usable-draft
 * `incomplete` / `completed` behavior. Uses only in-memory repositories and
 * deterministic scripted loop results; no PostgreSQL connection or model key.
 */
import { describe, expect, it } from 'vitest';

import {
  createCandidateWorkflowMemoryStore,
  InMemoryBudgetPersistenceRepository,
  InMemoryIdempotencyRepository,
} from '../../candidate-workflow/repositories/in-memory/in-memory-candidate-workflow.repositories.js';
import { idempotencyScope } from '../../candidate-workflow/repositories/prisma/prisma-mappers.js';
import { InMemoryGroupStore } from '../../groups/in-memory-group.store.js';
import { InMemoryPlanningRunRepository } from '../../planning-runs/in-memory-planning-run.repository.js';
import type { AgentLoop } from '../loop/agent-loop.js';
import type { PlanningRunInput } from './planning-run.request.js';
import { PlanningRunService } from './planning-run.service.js';

const input: PlanningRunInput = {
  prompt: 'Collect places',
  date: '2026-12-14',
  groupId: null,
  hoursFrom: '09:00',
  hoursTo: '17:00',
  startingPoint: 'p001',
  amountVnd: 200_000,
};

const endpoint = 'POST /api/v1/planning-runs';
const ownerId = 'user-1';

const usableDraft: Record<string, unknown> = {
  candidates: [{ placeId: 'p001', scores: { me: 8 } }],
};

type Result = Awaited<ReturnType<AgentLoop['run']>>;

function resultOf(
  status: Result['status'],
  draft: Result['draft'],
  limitReached: Result['limitReached'] = null,
  warnings: readonly string[] = [],
): Result {
  return {
    status,
    draft,
    warnings,
    limitReached,
    toolCalls: [],
    repairRounds: 0,
    usage: {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      costMicros: 0,
      pricedCalls: 0,
      unpricedCalls: 0,
    },
  };
}

function harness(makeResult: () => Result) {
  const store = createCandidateWorkflowMemoryStore();
  const budget = new InMemoryBudgetPersistenceRepository(store);
  const idempotency = new InMemoryIdempotencyRepository(store);
  const runs = new InMemoryPlanningRunRepository();
  let workerIndex = 0;
  let loopRuns = 0;

  const service = new PlanningRunService({
    groups: new InMemoryGroupStore(),
    runs,
    budgetRepository: budget,
    idempotency,
    nextWorkerId: () => `worker-${++workerIndex}`,
    loopFor: async () => {
      loopRuns += 1;
      return {
        run: async () => makeResult(),
      } as unknown as AgentLoop;
    },
  });

  return {
    service,
    store,
    budget,
    idempotency,
    runs,
    loopRuns: () => loopRuns,
  };
}

const INTERNAL_SECRETS = [
  'Gemini',
  'UNAVAILABLE',
  'COVERAGE_MISMATCH',
  'INTERNAL SECRET DETAIL',
  'The model provider failed:',
  'SELECT ',
  'stack',
  'm1',
];

function assertNoInternalsLeaked(problem: unknown) {
  const serialized = JSON.stringify(problem);
  for (const secret of INTERNAL_SECRETS) {
    expect(serialized).not.toContain(secret);
  }
}

async function rejectedRun(
  run: Promise<unknown>,
): Promise<Record<string, unknown>> {
  try {
    await run;
  } catch (error) {
    return error as Record<string, unknown>;
  }
  throw new Error('Expected the planning run to reject');
}

describe('T-PB-39 F4 fail-closed HTTP mapping', () => {
  const canonicalProblem = {
    type: 'agent-run-failed',
    title: 'Bad Gateway',
    status: 502,
    detail: 'The agent run failed and produced no usable draft.',
    code: 'AGENT_RUN_FAILED',
  };

  function cached(
    scope: string,
    store: ReturnType<typeof createCandidateWorkflowMemoryStore>,
  ) {
    return store.idempotency.get(scope);
  }

  it('provider failure with null draft returns 502 and caches/replays canonical 502', async () => {
    const h = harness(() =>
      resultOf('failed', null, null, [
        'The model provider failed: Gemini UNAVAILABLE, trace COVERAGE_MISMATCH',
      ]),
    );
    const key = 'provider-key';

    const first = await rejectedRun(
      h.service.run(ownerId, input, { idempotencyKey: key }),
    );
    expect(first).toMatchObject(canonicalProblem);
    assertNoInternalsLeaked(first);

    const scope = idempotencyScope(ownerId, endpoint, key);
    const row = cached(scope, h.store);
    expect(row).toMatchObject({
      status: 'completed',
      responseStatus: 502,
      responseBody: canonicalProblem,
      resultRef: row?.runId,
    });
    assertNoInternalsLeaked(row?.responseBody);

    const replay = await rejectedRun(
      h.service.run(ownerId, input, { idempotencyKey: key }),
    );
    expect(replay).toMatchObject(canonicalProblem);
    assertNoInternalsLeaked(replay);
    expect(h.loopRuns()).toBe(1);
    expect(h.store.idempotency.size).toBe(1);
    expect(
      (h.runs as unknown as { runs: Map<string, unknown> }).runs.size,
    ).toBe(1);
  });

  it('REPAIR_ROUNDS exhaustion with null draft returns 502 and replays canonical 502', async () => {
    const h = harness(() =>
      resultOf('failed', null, 'REPAIR_ROUNDS', [
        'Limit reached: REPAIR_ROUNDS.',
        'Invalid collection scores: COVERAGE_MISMATCH for me,m1',
      ]),
    );
    const key = 'repair-exhaustion-key';

    const first = await rejectedRun(
      h.service.run(ownerId, input, { idempotencyKey: key }),
    );
    expect(first).toMatchObject(canonicalProblem);
    assertNoInternalsLeaked(first);

    const scope = idempotencyScope(ownerId, endpoint, key);
    expect(cached(scope, h.store)).toMatchObject({
      status: 'completed',
      responseStatus: 502,
      responseBody: canonicalProblem,
    });

    const replay = await rejectedRun(
      h.service.run(ownerId, input, { idempotencyKey: key }),
    );
    expect(replay).toMatchObject(canonicalProblem);
    assertNoInternalsLeaked(replay);
    expect(h.loopRuns()).toBe(1);
  });

  it('TIMEOUT with null draft returns 502 and replays canonical 502', async () => {
    const h = harness(() =>
      resultOf('failed', null, 'TIMEOUT', ['Limit reached: TIMEOUT.']),
    );
    const key = 'timeout-key';

    const first = await rejectedRun(
      h.service.run(ownerId, input, { idempotencyKey: key }),
    );
    expect(first).toMatchObject(canonicalProblem);
    assertNoInternalsLeaked(first);

    expect(
      cached(idempotencyScope(ownerId, endpoint, key), h.store),
    ).toMatchObject({
      status: 'completed',
      responseStatus: 502,
      responseBody: canonicalProblem,
    });

    const replay = await rejectedRun(
      h.service.run(ownerId, input, { idempotencyKey: key }),
    );
    expect(replay).toMatchObject(canonicalProblem);
    assertNoInternalsLeaked(replay);
  });

  it('incomplete with a usable draft preserves 201 view and replay', async () => {
    const h = harness(() =>
      resultOf('incomplete', usableDraft, 'TOOL_CALLS', [
        'Limit reached: TOOL_CALLS.',
      ]),
    );
    const key = 'incomplete-key';

    const first = await h.service.run(ownerId, input, {
      idempotencyKey: key,
    });
    expect(first).toMatchObject({
      status: 'incomplete',
      draft: usableDraft,
      limitReached: 'TOOL_CALLS',
      validated: false,
    });

    const replay = await h.service.run(ownerId, input, {
      idempotencyKey: key,
    });
    expect(replay).toMatchObject({ ...first, replayed: true });
    expect(
      cached(idempotencyScope(ownerId, endpoint, key), h.store)?.responseStatus,
    ).toBe(200);
    expect(h.loopRuns()).toBe(1);
  });

  it('completed with a usable draft preserves existing success behavior', async () => {
    const h = harness(() => resultOf('completed', usableDraft));
    const first = await h.service.run(ownerId, input, {
      idempotencyKey: 'completed-key',
    });
    expect(first).toMatchObject({
      status: 'completed',
      draft: usableDraft,
      validated: true,
    });
  });

  it('failed with a non-null draft does not silently become a successful completed result', async () => {
    const h = harness(() =>
      resultOf('failed', usableDraft, 'SPEND_CAP', [
        'Durable ledger stopped the run: SPEND_CAP.',
      ]),
    );
    const view = await h.service.run(ownerId, input, {
      idempotencyKey: 'failed-with-draft-key',
    });
    expect(view.status).toBe('failed');
    expect(view.validated).toBe(false);
    expect(view.draft).toEqual(usableDraft);
  });

  it('failed with null draft and no warning still fails closed (no warning-prefix gate)', async () => {
    const h = harness(() => resultOf('failed', null, 'LEDGER_REJECTED', []));
    const first = await rejectedRun(
      h.service.run(ownerId, input, {
        idempotencyKey: 'no-warning-key',
      }),
    );
    expect(first).toMatchObject(canonicalProblem);
    assertNoInternalsLeaked(first);
  });

  it('a stale worker cannot overwrite a cached 502 after lease reclaim', async () => {
    const h = harness(() =>
      resultOf('failed', null, 'REPAIR_ROUNDS', ['INTERNAL SECRET DETAIL']),
    );
    const key = 'fenced-failure-key';
    const scope = idempotencyScope(ownerId, endpoint, key);

    const first = await rejectedRun(
      h.service.run(ownerId, input, { idempotencyKey: key }),
    );
    expect(first).toMatchObject(canonicalProblem);
    assertNoInternalsLeaked(first);

    await expect(
      h.idempotency.complete({
        scope,
        workerId: 'stale-worker',
        responseStatus: 200,
        responseBody: { status: 'completed', runId: 'fabricated' },
        resultRef: 'fabricated',
      }),
    ).rejects.toMatchObject({ name: 'WorkerFenceError' });

    const row = h.store.idempotency.get(scope)!;
    expect(row).toMatchObject({
      status: 'completed',
      responseStatus: 502,
      responseBody: canonicalProblem,
    });

    const replay = await rejectedRun(
      h.service.run(ownerId, input, { idempotencyKey: key }),
    );
    expect(replay).toMatchObject(canonicalProblem);
    assertNoInternalsLeaked(replay);
  });
});
