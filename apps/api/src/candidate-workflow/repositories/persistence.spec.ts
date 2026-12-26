import { describe, expect, it } from 'vitest';
import {
  createCandidateWorkflowMemoryStore,
  InMemoryBudgetPersistenceRepository,
  InMemoryCandidateItemRepository,
  InMemoryCandidateShortlistRepository,
  InMemoryIdempotencyRepository,
} from '../repositories/in-memory/in-memory-candidate-workflow.repositories.js';
import {
  IdempotencyFingerprintConflictError,
  ShortlistVersionConflictError,
  WorkerFenceError,
} from '../persistence.types.js';
import { idempotencyScope } from '../repositories/prisma/prisma-mappers.js';

const now = () => new Date();
const later = (ms: number) => new Date(now().getTime() + ms);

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

describe('C2-A in-memory repository primitives', () => {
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
    const confirmed = await shortlists.recordConfirmation({
      runId: 'run-1',
      expectedVersion: updated.version,
      status: 'CONFIRMED',
      confirmedAt: now(),
      confirmedBy: 'user-1',
    });
    expect(confirmed.confirmedBy).toBe('user-1');
    expect(confirmed.confirmedAt).toEqual(now());
  });

  it('enforces fencing on reservation, finalization and repair accounting', async () => {
    const { budget } = harness();
    await budget.getOrCreateAccount('run-1');
    await budget.createAttempt({
      logicalRunId: 'run-1',
      stage: 'COLLECTION',
      attempt: 0,
      workerId: 'worker-A',
      leaseExpiresAt: later(30_000),
    });
    const result = await budget.reserveToolCall({
      logicalRunId: 'run-1',
      stage: 'COLLECTION',
      attempt: 0,
      workerId: 'worker-A',
      leaseExpiresAt: later(30_000),
      reservedMs: 9_000,
    });
    expect(result.account.toolCallsUsed).toBe(1);
    expect(result.account.activeMsUsed).toBe(9_000);
    expect(result.reservation.seq).toBe(1);

    await budget.createAttempt({
      logicalRunId: 'run-1',
      stage: 'COLLECTION',
      attempt: 1,
      workerId: 'worker-B',
      leaseExpiresAt: later(60_000),
    });
    await expect(
      budget.finalizeReservation({
        logicalRunId: 'run-1',
        reservationId: result.reservation.reservationId,
        workerId: 'worker-A',
        outcome: 'ok',
        actualMs: 1_000,
      }),
    ).rejects.toBeInstanceOf(WorkerFenceError);
    const repair = await budget.incrementRepairRound({
      logicalRunId: 'run-1',
      stage: 'COLLECTION',
      attempt: 1,
      workerId: 'worker-B',
    });
    expect(repair.repairRoundsUsed).toBe(1);
  });

  it('claims one idempotency record per scope and rejects fingerprint reuse', async () => {
    const { idempotency } = harness();
    const input = {
      ownerId: 'user-1',
      endpoint: 'POST /planning-runs/:runId/shortlist/confirm',
      idempotencyKey: 'key-1',
      fingerprint: { runId: 'run-1', version: 3 },
      leaseExpiresAt: later(30_000),
      expiresAt: later(86_400_000),
    };
    const claimed = await idempotency.claim(input);
    expect(claimed?.scope).toBe(
      idempotencyScope('user-1', input.endpoint, 'key-1'),
    );
    expect(await idempotency.claim(input)).toBeNull();
    await expect(
      idempotency.assertFingerprint(claimed!.scope, {
        runId: 'run-1',
        version: 4,
      }),
    ).rejects.toBeInstanceOf(IdempotencyFingerprintConflictError);
    const completed = await idempotency.complete({
      scope: claimed!.scope,
      responseStatus: 200,
      responseBody: { status: 'CONFIRMED' },
      resultRef: '3',
    });
    expect(completed.responseBody).toEqual({ status: 'CONFIRMED' });
    expect(completed.resultRef).toBe('3');
  });
});
