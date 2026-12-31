import { describe, expect, it } from 'vitest';
import {
  createCandidateWorkflowMemoryStore,
  InMemoryBudgetPersistenceRepository,
  InMemoryCandidateItemRepository,
  InMemoryCandidateShortlistRepository,
  InMemoryIdempotencyRepository,
} from '../repositories/in-memory/in-memory-candidate-workflow.repositories.js';
import {
  BUDGET_LIMITS,
  BudgetLimitError,
  IdempotencyFingerprintConflictError,
  InvalidLedgerRequestError,
  ShortlistVersionConflictError,
  WorkerFenceError,
} from '../persistence.types.js';
import { idempotencyScope } from '../repositories/prisma/prisma-mappers.js';

const now = () => new Date();
const later = (ms: number) => new Date(now().getTime() + ms);

/** A caller-owned fixed clock for deterministic transition-timestamp tests. */
const fixedClock = (iso: string) => {
  const timestamp = new Date(iso);
  return { timestamp, now: () => new Date(timestamp.getTime()) };
};

function harness() {
  const store = createCandidateWorkflowMemoryStore();
  return {
    store,
    shortlists: new InMemoryCandidateShortlistRepository(store),
    items: new InMemoryCandidateItemRepository(store),
    budget: new InMemoryBudgetPersistenceRepository(store),
    idempotency: new InMemoryIdempotencyRepository(store),
  };
}

describe('C2-A/C2-B in-memory repository primitives and budget arithmetic', () => {
  it('preserves stable candidate identity, ordinal and pin boolean', async () => {
    const { shortlists, items } = harness();
    const shortlist = await shortlists.create({
      runId: 'run-1',
      ownerId: 'user-1',
      groupId: null,
      status: 'COLLECTING',
    });
    const fixedId = '11111111-1111-4111-8111-111111111111';
    const created = await items.createMany([
      {
        candidateId: fixedId,
        shortlistId: shortlist.id,
        placeId: 'p001',
        ordinal: 0,
        scores: { 'user-1': 9 },
        reasoning: { 'user-1': 'near the centre' },
        provenance: { tool: 'search_places' },
        pinned: true,
      },
    ]);
    expect(created[0]?.candidateId).toBe(fixedId);
    expect(created[0]?.pinned).toBe(true);
    expect(created[0]?.selection).toBe(true);

    const loaded = await shortlists.loadWithItems('run-1');
    expect(loaded?.items.map((i) => i.ordinal)).toEqual([0]);
    await expect(
      items.createMany([
        {
          shortlistId: shortlist.id,
          placeId: 'p001',
          ordinal: 1,
          scores: {},
          reasoning: {},
          provenance: {},
        },
      ]),
    ).rejects.toThrow(/Duplicate/);
    await expect(
      items.createMany([
        {
          shortlistId: shortlist.id,
          placeId: 'p002',
          ordinal: 0,
          scores: {},
          reasoning: {},
          provenance: {},
        },
      ]),
    ).rejects.toThrow(/Duplicate/);
  });

  it('rejects stale shortlist versions on state update and confirmation', async () => {
    const { shortlists } = harness();
    const created = await shortlists.create({
      runId: 'run-1',
      ownerId: 'user-1',
      groupId: null,
      status: 'COLLECTING',
    });
    const updated = await shortlists.updateState({
      runId: 'run-1',
      expectedVersion: created.version,
      status: 'READY',
    });
    expect(updated.version).toBe(2);
    await expect(
      shortlists.updateState({
        runId: 'run-1',
        expectedVersion: created.version,
        status: 'READY',
      }),
    ).rejects.toBeInstanceOf(ShortlistVersionConflictError);
    await expect(
      shortlists.recordConfirmation({
        runId: 'run-1',
        expectedVersion: created.version,
        status: 'CONFIRMED',
        confirmedAt: now(),
        confirmedBy: 'user-1',
      }),
    ).rejects.toBeInstanceOf(ShortlistVersionConflictError);
    // The caller owns the transition timestamp; capture it once and compare
    // against that exact value rather than reading a live clock again.
    const confirmation = fixedClock('2026-12-31T15:24:18.220Z');
    const confirmed = await shortlists.recordConfirmation({
      runId: 'run-1',
      expectedVersion: updated.version,
      status: 'CONFIRMED',
      confirmedAt: confirmation.now(),
      confirmedBy: 'user-1',
    });
    expect(confirmed.confirmedBy).toBe('user-1');
    expect(confirmed.confirmedAt).toEqual(confirmation.timestamp);
    expect(confirmed.version).toBe(3);
    expect(confirmed.status).toBe('CONFIRMED');

    // A stale-version confirmation must leave the stored timestamp intact.
    await expect(
      shortlists.recordConfirmation({
        runId: 'run-1',
        expectedVersion: created.version,
        status: 'CONFIRMED',
        confirmedAt: fixedClock('2026-12-31T15:24:19.000Z').now(),
        confirmedBy: 'user-1',
      }),
    ).rejects.toBeInstanceOf(ShortlistVersionConflictError);
    expect((await shortlists.findByRunId('run-1'))?.confirmedAt).toEqual(
      confirmation.timestamp,
    );
  });

  it('enforces 12-call, 90s and 2-repair boundaries cumulatively across stages', async () => {
    const { budget } = harness();
    await budget.getOrCreateAccount('run-1');
    await budget.createAttempt({
      logicalRunId: 'run-1',
      stage: 'COLLECTION',
      attempt: 0,
      workerId: 'worker-A',
      leaseExpiresAt: later(120_000),
    });
    for (let i = 0; i < BUDGET_LIMITS.MAX_TOOL_CALLS; i++) {
      const t = 7_500;
      const r = await budget.reserveToolCall({
        logicalRunId: 'run-1',
        stage: 'COLLECTION',
        attempt: 0,
        workerId: 'worker-A',
        leaseExpiresAt: later(120_000),
        reservedMs: t,
      });
      expect(r.account.toolCallsUsed).toBe(0);
      expect((await budget.snapshot('run-1'))?.reservedActiveMs).toBe(
        (i + 1) * t,
      );
    }
    await expect(
      budget.reserveToolCall({
        logicalRunId: 'run-1',
        stage: 'COLLECTION',
        attempt: 0,
        workerId: 'worker-A',
        leaseExpiresAt: later(120_000),
        reservedMs: 100,
      }),
    ).rejects.toBeInstanceOf(BudgetLimitError);
    const snap = await budget.snapshot('run-1');
    expect(snap?.remainingToolCalls).toBe(0);
    expect(snap?.remainingActiveMs).toBe(0);
    expect(snap?.reservedToolCalls).toBe(12);

    await budget.createAttempt({
      logicalRunId: 'run-1',
      stage: 'SCHEDULE',
      attempt: 1,
      workerId: 'worker-B',
      leaseExpiresAt: later(120_000),
    });
    await expect(
      budget.reserveToolCall({
        logicalRunId: 'run-1',
        stage: 'SCHEDULE',
        attempt: 1,
        workerId: 'worker-B',
        leaseExpiresAt: later(120_000),
        reservedMs: 1,
      }),
    ).rejects.toBeInstanceOf(BudgetLimitError);
  });

  it('handles reservation state transitions, refund and idempotent replay', async () => {
    const { budget } = harness();
    await budget.getOrCreateAccount('run-1');
    await budget.createAttempt({
      logicalRunId: 'run-1',
      stage: 'COLLECTION',
      attempt: 0,
      workerId: 'worker-A',
      leaseExpiresAt: later(120_000),
    });
    const r = await budget.reserveToolCall({
      logicalRunId: 'run-1',
      stage: 'COLLECTION',
      attempt: 0,
      workerId: 'worker-A',
      leaseExpiresAt: later(120_000),
      reservedMs: 9_000,
    });
    expect(r.reservation.status).toBe('RESERVED');
    expect(r.window.status).toBe('OPEN');
    const final = {
      logicalRunId: 'run-1',
      reservationId: r.reservation.reservationId,
      workerId: 'worker-A',
      outcome: 'success',
      actualMs: 2_500,
    };
    const settled = await budget.finalizeReservation(final);
    expect(settled.status).toBe('FINALIZED');
    expect((await budget.snapshot('run-1'))?.account.activeMsUsed).toBe(2_500);
    expect((await budget.snapshot('run-1'))?.reservedActiveMs).toBe(0);
    expect((await budget.finalizeReservation(final)).status).toBe('FINALIZED');
    await expect(
      budget.finalizeReservation({ ...final, outcome: 'failure' }),
    ).rejects.toBeInstanceOf(WorkerFenceError);
    await expect(
      budget.finalizeReservation({ ...final, actualMs: 9_001 }),
    ).rejects.toBeInstanceOf(WorkerFenceError);
  });

  it('rejects invalid stage/attempt/sequence/lease inputs', async () => {
    const { budget } = harness();
    await budget.getOrCreateAccount('run-1');
    await budget.createAttempt({
      logicalRunId: 'run-1',
      stage: 'COLLECTION',
      attempt: 0,
      workerId: 'worker-A',
      leaseExpiresAt: later(120_000),
    });
    await expect(
      budget.createAttempt({
        logicalRunId: 'run-1',
        stage: 'INVALID',
        attempt: 0,
        workerId: 'worker-A',
        leaseExpiresAt: later(120_000),
      }),
    ).rejects.toBeInstanceOf(InvalidLedgerRequestError);
    await expect(
      budget.reserveToolCall({
        logicalRunId: 'run-1',
        stage: 'COLLECTION',
        attempt: 0,
        workerId: 'worker-A',
        leaseExpiresAt: later(120_000),
        reservedMs: 0,
      }),
    ).rejects.toBeInstanceOf(InvalidLedgerRequestError);
    await expect(
      budget.reserveToolCall({
        logicalRunId: 'run-1',
        stage: 'COLLECTION',
        attempt: 0,
        workerId: 'worker-A',
        leaseExpiresAt: later(120_000),
        reservedMs: 1_000,
        seq: -1,
      }),
    ).rejects.toBeInstanceOf(InvalidLedgerRequestError);
    await expect(
      budget.reserveToolCall({
        logicalRunId: 'run-1',
        stage: 'COLLECTION',
        attempt: 0,
        workerId: 'worker-A',
        leaseExpiresAt: now(),
        reservedMs: 1_000,
      }),
    ).rejects.toBeInstanceOf(InvalidLedgerRequestError);
  });

  it('distinguishes repair accepted, limit-reached, duplicate and invalid ownership', async () => {
    const { budget } = harness();
    await budget.getOrCreateAccount('run-1');
    await budget.createAttempt({
      logicalRunId: 'run-1',
      stage: 'COLLECTION',
      attempt: 0,
      workerId: 'worker-A',
      leaseExpiresAt: later(120_000),
    });
    const fenced = {
      logicalRunId: 'run-1',
      stage: 'COLLECTION',
      attempt: 0,
      workerId: 'worker-A',
    };
    expect(
      (await budget.incrementRepairRound({ ...fenced, operationId: 'r1' }))
        .status,
    ).toBe('accepted');
    expect(
      (await budget.incrementRepairRound({ ...fenced, operationId: 'r1' }))
        .status,
    ).toBe('duplicate');
    expect(
      (await budget.incrementRepairRound({ ...fenced, operationId: 'r2' }))
        .status,
    ).toBe('accepted');
    expect(
      (await budget.incrementRepairRound({ ...fenced, operationId: 'r3' }))
        .status,
    ).toBe('limit-reached');
    expect(
      (
        await budget.incrementRepairRound({
          ...fenced,
          operationId: 'r4',
          workerId: 'stale',
        })
      ).status,
    ).toBe('invalid-ownership-or-state');
    expect((await budget.snapshot('run-1'))?.account.repairRoundsUsed).toBe(2);
  });

  it('recovers expired leases idempotently and fences stale workers', async () => {
    const { budget } = harness();
    await budget.getOrCreateAccount('run-1');
    await budget.createAttempt({
      logicalRunId: 'run-1',
      stage: 'COLLECTION',
      attempt: 0,
      workerId: 'stale',
      leaseExpiresAt: later(120_000),
    });
    const r = await budget.reserveToolCall({
      logicalRunId: 'run-1',
      stage: 'COLLECTION',
      attempt: 0,
      workerId: 'stale',
      leaseExpiresAt: later(120_000),
      reservedMs: 9_000,
    });
    const recover = { logicalRunId: 'run-1', now: later(120_001) };
    const first = await budget.recoverExpiredLeases(recover);
    const second = await budget.recoverExpiredLeases(recover);
    expect(first.activeMsUsed).toBe(9_000);
    expect(second.activeMsUsed).toBe(9_000);
    expect((await budget.snapshot('run-1'))?.reservedToolCalls).toBe(0);
    await expect(
      budget.finalizeReservation({
        logicalRunId: 'run-1',
        reservationId: r.reservation.reservationId,
        workerId: 'stale',
        outcome: 'success',
        actualMs: 1_000,
      }),
    ).rejects.toBeInstanceOf(WorkerFenceError);
  });

  it('claims one idempotency record per scope and fences reclaimed completions', async () => {
    const { idempotency } = harness();
    const input = {
      ownerId: 'user-1',
      endpoint: 'POST /planning-runs/:runId/shortlist/confirm',
      idempotencyKey: 'key-1',
      fingerprint: { runId: 'run-1', version: 3 },
      workerId: 'worker-A',
      leaseExpiresAt: later(30_000),
      expiresAt: later(86_400_000),
    };
    const claimed = await idempotency.claim(input);
    expect(claimed?.scope).toBe(
      idempotencyScope('user-1', input.endpoint, 'key-1'),
    );
    expect((await idempotency.claim(input)).scope).toBe(claimed!.scope);
    await expect(
      idempotency.claim({
        ...input,
        fingerprint: { runId: 'run-1', version: 4 },
      }),
    ).rejects.toBeInstanceOf(IdempotencyFingerprintConflictError);
    expect(
      idempotencyScope('user-1', 'POST /a', 'key') !==
        idempotencyScope('user-2', 'POST /a', 'key'),
    ).toBe(true);
    expect(
      idempotencyScope('user-1', 'POST /a', 'key') !==
        idempotencyScope('user-1', 'POST /b', 'key'),
    ).toBe(true);
    expect(
      idempotencyScope('user-1', 'POST /a', 'key') !==
        idempotencyScope('user-1', 'POST /a', 'other'),
    ).toBe(true);

    const completion = {
      scope: claimed!.scope,
      workerId: 'worker-A',
      responseStatus: 200,
      responseBody: { status: 'CONFIRMED' },
      resultRef: '3',
    };
    expect((await idempotency.complete(completion)).status).toBe('completed');
    expect((await idempotency.complete(completion)).status).toBe('completed');
    await expect(
      idempotency.complete({
        ...completion,
        responseBody: { status: 'OTHER' },
      }),
    ).rejects.toBeInstanceOf(WorkerFenceError);

    const next = await idempotency.claim({
      ...input,
      idempotencyKey: 'key-2',
      leaseExpiresAt: new Date(Date.now() - 1_000),
    });
    const reclaimed = await idempotency.reclaimExpiredLease(
      next.scope,
      later(60_000),
      'worker-B',
    );
    expect(reclaimed?.workerId).toBe('worker-B');
    await expect(
      idempotency.complete({ ...completion, scope: next.scope }),
    ).rejects.toBeInstanceOf(WorkerFenceError);
    expect(
      (
        await idempotency.complete({
          ...completion,
          scope: next.scope,
          workerId: 'worker-B',
        })
      ).status,
    ).toBe('completed');
  });
});
