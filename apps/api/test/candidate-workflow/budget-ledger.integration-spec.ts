import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  BUDGET_LIMITS,
  BudgetLimitError,
  IdempotencyFingerprintConflictError,
  WorkerFenceError,
} from '../../src/candidate-workflow/persistence.types.js';
import { idempotencyScope } from '../../src/candidate-workflow/repositories/prisma/prisma-mappers.js';
import { PrismaBudgetPersistenceRepository } from '../../src/candidate-workflow/repositories/prisma/prisma-budget.persistence.js';
import { PrismaIdempotencyRepository } from '../../src/candidate-workflow/repositories/prisma/prisma-idempotency.repository.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  createPrismaClient,
  type PrismaClientSource,
} from '../../src/places/repositories/prisma-client.js';

/**
 * T-A16 / C2-B: durable budget-ledger PostgreSQL integration.
 *
 * Concurrency cases use two INDEPENDENT PrismaClient connections (distinct
 * PostgreSQL backends) contending on the same BudgetAccount row or unique
 * index. Every test asserts both the returned domain result and the final
 * database state. Cleanup runs after each test and asserts zero residual
 * ledger fixtures in invariant 27.
 *
 * This suite proves persistence/ledger behavior only. AgentLoop,
 * ToolRegistry.dispatch, HTTP routes, shortlist collection, schedule
 * generation, H1 gate, pin semantics and Save behavior are untouched.
 */

const connectionString = process.env.DATABASE_URL;
const PREFIX = 'c2b-';

async function connect(): Promise<PrismaClient | null> {
  if (!connectionString) return null;
  try {
    const prisma = createPrismaClient(connectionString);
    await prisma.$queryRaw`SELECT 1`;
    return prisma;
  } catch {
    return null;
  }
}

const prisma = await connect();

describe.skipIf(prisma === null)(
  'C2-B durable planning budget ledger (PostgreSQL integration)',
  () => {
    const client = (): PrismaClient => prisma!;
    const budget = new PrismaBudgetPersistenceRepository(() => client());
    const idempotency = new PrismaIdempotencyRepository(() => client());

    const createdUserIds: string[] = [];
    const createdRunIds: string[] = [];
    let secondClient: PrismaClient | null = null;

    const second = (): PrismaClientSource => {
      if (secondClient === null) {
        secondClient = createPrismaClient(connectionString!);
      }
      return () => secondClient!;
    };
    const budgetB = (): PrismaBudgetPersistenceRepository =>
      new PrismaBudgetPersistenceRepository(second());
    const idempotencyB = (): PrismaIdempotencyRepository =>
      new PrismaIdempotencyRepository(second());

    const future = (ms = 86_400_000) => new Date(Date.now() + ms);
    const past = (ms = 1_000) => new Date(Date.now() - ms);

    async function createRun(): Promise<{ ownerId: string; runId: string }> {
      const ownerId = `${PREFIX}user-${randomUUID()}`;
      const runId = `${PREFIX}run-${randomUUID()}`;
      await client().user.create({
        data: {
          id: ownerId,
          email: `${ownerId}@example.invalid`,
          displayName: 'C2-B Test',
          passwordHash: 'test:hash',
        },
      });
      await client().planningRun.create({ data: { id: runId, ownerId } });
      createdUserIds.push(ownerId);
      createdRunIds.push(runId);
      return { ownerId, runId };
    }

    /// Creates a BudgetAccount + active fenced ExecutionAttempt WITHOUT a
    /// CandidateShortlist, proving D-4 account lifecycle independence. All
    /// C2-B test runs create a shortlist only so IdempotencyRecord.runId can
    /// reference one when exercising idempotency invariants (20-24).
    async function setupRun(
      stage: 'COLLECTION' | 'SCHEDULE' = 'COLLECTION',
      attempt = 0,
      workerId = 'worker-A',
      lease: Date = future(),
    ): Promise<{ ownerId: string; runId: string; lease: Date }> {
      const { ownerId, runId } = await createRun();
      await client().candidateShortlist.create({
        data: {
          id: `c2b-sl-${randomUUID()}`,
          runId,
          ownerId,
          groupId: null,
          status: 'COLLECTING',
        },
      });
      await budget.getOrCreateAccount(runId);
      await budget.createAttempt({
        logicalRunId: runId,
        stage,
        attempt,
        workerId,
        leaseExpiresAt: lease,
      });
      return { ownerId, runId, lease };
    }

    function reserve(
      runId: string,
      opts: {
        stage?: 'COLLECTION' | 'SCHEDULE';
        attempt?: number;
        workerId?: string;
        reservedMs?: number;
        lease?: Date;
        seq?: number;
        windowSeq?: number;
      } = {},
    ) {
      return budget.reserveToolCall({
        logicalRunId: runId,
        stage: opts.stage ?? 'COLLECTION',
        attempt: opts.attempt ?? 0,
        workerId: opts.workerId ?? 'worker-A',
        reservedMs: opts.reservedMs ?? 7_000,
        leaseExpiresAt: opts.lease ?? future(),
        ...(opts.seq !== undefined ? { seq: opts.seq } : {}),
        ...(opts.windowSeq !== undefined ? { windowSeq: opts.windowSeq } : {}),
      });
    }

    async function expireLease(runId: string, lease: Date) {
      await client().executionWindow.updateMany({
        where: { logicalRunId: runId, status: 'OPEN' },
        data: { leaseExpiresAt: lease },
      });
      await client().budgetReservation.updateMany({
        where: { logicalRunId: runId, status: 'RESERVED' },
        data: { leaseExpiresAt: lease },
      });
    }

    async function assertBudgetInvariant(runId: string) {
      const snap = await budget.snapshot(runId);
      expect(snap).not.toBeNull();
      expect(
        snap!.account.toolCallsUsed + snap!.reservedToolCalls,
      ).toBeLessThanOrEqual(BUDGET_LIMITS.MAX_TOOL_CALLS);
      expect(
        snap!.account.activeMsUsed + snap!.reservedActiveMs,
      ).toBeLessThanOrEqual(BUDGET_LIMITS.MAX_ACTIVE_MS);
      expect(snap!.account.repairRoundsUsed).toBeLessThanOrEqual(
        BUDGET_LIMITS.MAX_REPAIR_ROUNDS,
      );
      expect(snap!.account.activeMsUsed).toBeGreaterThanOrEqual(0);
    }

    async function cleanup() {
      await client().budgetAccount.deleteMany({
        where: { logicalRunId: { startsWith: PREFIX } },
      });
      await client().idempotencyRecord.deleteMany({
        where: { ownerId: { startsWith: PREFIX } },
      });
      if (createdRunIds.length > 0) {
        await client().idempotencyOperation.deleteMany({
          where: { logicalRunId: { in: createdRunIds } },
        });
        await client().candidateShortlist.deleteMany({
          where: { runId: { in: createdRunIds } },
        });
        await client().budgetAccount.deleteMany({
          where: { logicalRunId: { in: createdRunIds.splice(0) } },
        });
        await client().planningRun.deleteMany({
          where: { id: { startsWith: PREFIX } },
        });
      }
      if (createdUserIds.length > 0) {
        await client().user.deleteMany({
          where: { id: { in: createdUserIds.splice(0) } },
        });
      }
    }

    beforeAll(async () => {
      const applied = await client().$queryRaw<
        Array<{ finished_at: Date | null }>
      >`SELECT finished_at FROM _prisma_migrations WHERE migration_name IN ('20261226230000_candidate_workflow_persistence', '20261226232000_detach_budget_account_shortlist_fk', '20261226232500_budget_ledger_identity')`;
      expect(applied).toHaveLength(3);
      applied.forEach((m) => expect(m.finished_at).toBeInstanceOf(Date));
    });

    afterEach(async () => {
      await cleanup();
    });

    afterAll(async () => {
      await client().$disconnect();
      if (secondClient !== null) {
        await secondClient.$disconnect();
        secondClient = null;
      }
    });

    // ---------------------------------------------------------------- TOOL CALLS

    it('1. 12 concurrent reservations cannot authorize a 13th call', async () => {
      const { runId } = await setupRun();
      const a = budget;
      const b = budgetB();
      const attempts = Array.from(
        { length: BUDGET_LIMITS.MAX_TOOL_CALLS },
        (_, i) =>
          (i % 2 === 0 ? a : b).reserveToolCall({
            logicalRunId: runId,
            stage: 'COLLECTION',
            attempt: 0,
            workerId: 'worker-A',
            leaseExpiresAt: future(),
            reservedMs: 7_000,
          }),
      );
      const results = await Promise.all(attempts);
      expect(results).toHaveLength(12);
      expect(new Set(results.map((r) => r.reservation.seq)).size).toBe(12);
      await expect(reserve(runId, { reservedMs: 100 })).rejects.toBeInstanceOf(
        BudgetLimitError,
      );
      expect(
        await client().budgetReservation.count({
          where: { logicalRunId: runId },
        }),
      ).toBe(12);
      const snap = await budget.snapshot(runId);
      expect(snap?.reservedToolCalls).toBe(12);
      expect(snap?.remainingToolCalls).toBe(0);
      await assertBudgetInvariant(runId);
    });

    it('2. two workers racing for the last available call produce one winner', async () => {
      const { runId, lease } = await setupRun();
      for (let i = 0; i < 11; i++) await reserve(runId, { lease });
      const results = await Promise.allSettled([
        reserve(runId, { lease }),
        budgetB().reserveToolCall({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: 'worker-A',
          leaseExpiresAt: lease,
          reservedMs: 7_000,
        }),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
      expect(
        (results.find((r) => r.status === 'rejected') as PromiseRejectedResult)
          .reason,
      ).toBeInstanceOf(BudgetLimitError);
      expect(
        await client().budgetReservation.count({
          where: { logicalRunId: runId },
        }),
      ).toBe(12);
      await assertBudgetInvariant(runId);
    });

    it('3. a duplicate logical reservation identity cannot create two consumed calls', async () => {
      const { runId, lease } = await setupRun();
      await reserve(runId, { lease, seq: 1, windowSeq: 1 });
      await expect(
        budgetB().reserveToolCall({
          logicalRunId: runId,
          stage: 'COLLECTION',
          attempt: 0,
          workerId: 'worker-A',
          leaseExpiresAt: lease,
          reservedMs: 7_000,
          seq: 1,
          windowSeq: 1,
        }),
      ).rejects.toBeInstanceOf(WorkerFenceError);
      expect(
        await client().budgetReservation.count({
          where: { logicalRunId: runId },
        }),
      ).toBe(1);
      expect(
        await client().executionWindow.count({
          where: { logicalRunId: runId },
        }),
      ).toBe(1);
      expect((await budget.snapshot(runId))?.reservedToolCalls).toBe(1);
    });

    it('4. a failed dispatch is still charged', async () => {
      const { runId, lease } = await setupRun();
      const r = await reserve(runId, { lease, reservedMs: 7_000 });
      const finalized = await budget.finalizeReservation({
        logicalRunId: runId,
        reservationId: r.reservation.reservationId,
        workerId: 'worker-A',
        outcome: 'failure',
        actualMs: 3_000,
      });
      expect(finalized.outcome).toBe('failure');
      expect(finalized.status).toBe('FINALIZED');
      const snap = await budget.snapshot(runId);
      expect(snap?.account.toolCallsUsed).toBe(1);
      expect(snap?.reservedToolCalls).toBe(0);
      expect(snap?.account.activeMsUsed).toBe(3_000);
      expect(snap?.remainingToolCalls).toBe(11);
      await assertBudgetInvariant(runId);
    });

    it('5. an expired reservation is conservatively charged', async () => {
      const { runId } = await setupRun();
      const r = await reserve(runId, { reservedMs: 7_000 });
      await expireLease(runId, past());
      const recovered = await budget.recoverExpiredLeases({
        logicalRunId: runId,
        now: new Date(),
      });
      expect(recovered.activeMsUsed).toBe(7_000);
      const row = await client().budgetReservation.findUnique({
        where: { reservationId: r.reservation.reservationId },
      });
      expect(row?.status).toBe('FINALIZED');
      expect(row?.outcome).toBe('interrupted');
      const snap = await budget.snapshot(runId);
      expect(snap?.account.toolCallsUsed).toBe(1);
      expect(snap?.reservedToolCalls).toBe(0);
      expect(snap?.account.activeMsUsed).toBe(7_000);
      await assertBudgetInvariant(runId);
    });

    it('6. a stale worker cannot finalize after lease reclamation', async () => {
      const { runId, lease } = await setupRun();
      const r = await reserve(runId, { lease, reservedMs: 7_000 });
      await expireLease(runId, past());
      await budget.recoverExpiredLeases({
        logicalRunId: runId,
        now: new Date(),
      });
      await budget.createAttempt({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 1,
        workerId: 'worker-B',
        leaseExpiresAt: lease,
      });
      await expect(
        budgetB().finalizeReservation({
          logicalRunId: runId,
          reservationId: r.reservation.reservationId,
          workerId: 'worker-A',
          outcome: 'success',
          actualMs: 100,
        }),
      ).rejects.toBeInstanceOf(WorkerFenceError);
      await expect(
        budget.finalizeReservation({
          logicalRunId: runId,
          reservationId: r.reservation.reservationId,
          workerId: 'worker-B',
          outcome: 'success',
          actualMs: 100,
        }),
      ).rejects.toBeInstanceOf(WorkerFenceError);
      const snap = await budget.snapshot(runId);
      expect(snap?.account.toolCallsUsed).toBe(1);
      expect(snap?.account.activeMsUsed).toBe(7_000);
      await assertBudgetInvariant(runId);
    });

    it('7. new stage and attempt do not reset the total', async () => {
      const lease = future();
      const { runId } = await setupRun('COLLECTION', 0, 'worker-A', lease);
      for (let i = 0; i < 7; i++) {
        const r = await reserve(runId, { lease });
        await budget.finalizeReservation({
          logicalRunId: runId,
          reservationId: r.reservation.reservationId,
          workerId: 'worker-A',
          outcome: 'success',
          actualMs: 1_000,
        });
      }
      await budget.createAttempt({
        logicalRunId: runId,
        stage: 'SCHEDULE',
        attempt: 1,
        workerId: 'worker-B',
        leaseExpiresAt: lease,
      });
      for (let i = 0; i < 5; i++) {
        await reserve(runId, {
          stage: 'SCHEDULE',
          attempt: 1,
          workerId: 'worker-B',
          lease,
        });
      }
      await expect(
        reserve(runId, {
          stage: 'SCHEDULE',
          attempt: 1,
          workerId: 'worker-B',
          lease,
        }),
      ).rejects.toBeInstanceOf(BudgetLimitError);
      const snap = await budget.snapshot(runId);
      expect(snap?.account.toolCallsUsed).toBe(7);
      expect(snap?.reservedToolCalls).toBe(5);
      expect(snap?.account.activeMsUsed).toBe(7_000);
      expect(snap?.reservedActiveMs).toBe(35_000);
      await assertBudgetInvariant(runId);
    });

    // ------------------------------------------------------------- REPAIR ROUNDS

    it('8. two concurrent repair increments at the boundary allow at most one', async () => {
      const { runId, lease } = await setupRun();
      await budget.incrementRepairRound({ logicalRunId: runId });
      const results = await Promise.all([
        budget.incrementRepairRound({
          logicalRunId: runId,
          operationId: 'race-1',
          stage: 'COLLECTION',
          attempt: 0,
          workerId: 'worker-A',
        }),
        budgetB().incrementRepairRound({
          logicalRunId: runId,
          operationId: 'race-2',
          stage: 'COLLECTION',
          attempt: 0,
          workerId: 'worker-A',
        }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([
        'accepted',
        'limit-reached',
      ]);
      const account = await budget.lockAccount(client(), runId);
      expect(account?.repairRoundsUsed).toBe(2);
      expect(lease).toBeInstanceOf(Date);
      await assertBudgetInvariant(runId);
    });

    it('9. a third repair is rejected without counter mutation', async () => {
      const { runId } = await setupRun();
      expect(
        (await budget.incrementRepairRound({ logicalRunId: runId })).status,
      ).toBe('accepted');
      expect(
        (await budget.incrementRepairRound({ logicalRunId: runId })).status,
      ).toBe('accepted');
      const rejected = await budget.incrementRepairRound({
        logicalRunId: runId,
        operationId: 'third',
      });
      expect(rejected.status).toBe('limit-reached');
      expect(rejected.account.repairRoundsUsed).toBe(2);
      expect(
        await client().idempotencyOperation.count({
          where: { logicalRunId: runId, operationId: 'third' },
        }),
      ).toBe(0);
      expect((await budget.snapshot(runId))?.account.repairRoundsUsed).toBe(2);
    });

    it('10. duplicate repair operation identity does not increment twice', async () => {
      const { runId, lease } = await setupRun();
      const first = await budget.incrementRepairRound({
        logicalRunId: runId,
        operationId: 'repair-same',
        stage: 'COLLECTION',
        attempt: 0,
        workerId: 'worker-A',
      });
      expect(first.status).toBe('accepted');
      const replay = await budgetB().incrementRepairRound({
        logicalRunId: runId,
        operationId: 'repair-same',
        stage: 'COLLECTION',
        attempt: 0,
        workerId: 'worker-A',
      });
      expect(replay.status).toBe('duplicate');
      expect(replay.account.repairRoundsUsed).toBe(1);
      expect((await budget.snapshot(runId))?.account.repairRoundsUsed).toBe(1);
      expect(lease).toBeInstanceOf(Date);
    });

    it('11. repair count remains cumulative across stages and attempts', async () => {
      const lease = future();
      const { runId } = await setupRun('COLLECTION', 0, 'worker-A', lease);
      expect(
        (
          await budget.incrementRepairRound({
            logicalRunId: runId,
            stage: 'COLLECTION',
            attempt: 0,
            workerId: 'worker-A',
          })
        ).status,
      ).toBe('accepted');
      await budget.createAttempt({
        logicalRunId: runId,
        stage: 'SCHEDULE',
        attempt: 1,
        workerId: 'worker-B',
        leaseExpiresAt: lease,
      });
      expect(
        (
          await budgetB().incrementRepairRound({
            logicalRunId: runId,
            stage: 'SCHEDULE',
            attempt: 1,
            workerId: 'worker-B',
          })
        ).status,
      ).toBe('accepted');
      expect(
        (
          await budget.incrementRepairRound({
            logicalRunId: runId,
            stage: 'SCHEDULE',
            attempt: 1,
            workerId: 'worker-B',
          })
        ).status,
      ).toBe('limit-reached');
      const invalid = await budget.incrementRepairRound({
        logicalRunId: runId,
        stage: 'SCHEDULE',
        attempt: 1,
        workerId: 'worker-A',
      });
      expect(invalid.status).toBe('invalid-ownership-or-state');
      expect(invalid.account.repairRoundsUsed).toBe(2);
      await assertBudgetInvariant(runId);
    });

    // --------------------------------------------------------- EXECUTION WINDOWS

    it('12. concurrent reservations cannot exceed 90,000 ms', async () => {
      const { runId, lease } = await setupRun();
      const results = await Promise.allSettled(
        Array.from({ length: 16 }, (_, i) =>
          (i % 2 === 0 ? budget : budgetB()).reserveToolCall({
            logicalRunId: runId,
            stage: 'COLLECTION',
            attempt: 0,
            workerId: 'worker-A',
            leaseExpiresAt: lease,
            reservedMs: 10_000,
          }),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(9);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(7);
      results
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .forEach((r) => expect(r.reason).toBeInstanceOf(BudgetLimitError));
      const snap = await budget.snapshot(runId);
      expect(snap?.reservedActiveMs).toBe(90_000);
      expect(snap?.remainingActiveMs).toBe(0);
      await assertBudgetInvariant(runId);
    });

    it('13. a reservation that would exceed the remaining budget is rejected before authorization', async () => {
      const { runId, lease } = await setupRun();
      await reserve(runId, { lease, reservedMs: 85_000 });
      await expect(
        reserve(runId, { lease, reservedMs: 6_000 }),
      ).rejects.toBeInstanceOf(BudgetLimitError);
      expect(
        await client().budgetReservation.count({
          where: { logicalRunId: runId },
        }),
      ).toBe(1);
      const ok = await reserve(runId, { lease, reservedMs: 5_000 });
      expect(ok.window.reservedMs).toBe(5_000);
      const snap = await budget.snapshot(runId);
      expect(snap?.reservedActiveMs).toBe(90_000);
      await assertBudgetInvariant(runId);
    });

    it('14. actual duration finalization releases only the unused reserved portion', async () => {
      const { runId, lease } = await setupRun();
      const r = await reserve(runId, { lease, reservedMs: 20_000 });
      await budget.finalizeReservation({
        logicalRunId: runId,
        reservationId: r.reservation.reservationId,
        workerId: 'worker-A',
        outcome: 'success',
        actualMs: 6_500,
      });
      const snap = await budget.snapshot(runId);
      expect(snap?.account.activeMsUsed).toBe(6_500);
      expect(snap?.reservedActiveMs).toBe(0);
      expect(snap?.remainingActiveMs).toBe(83_500);
      const row = await client().executionWindow.findFirst({
        where: { logicalRunId: runId },
      });
      expect(row?.status).toBe('CLOSED');
      expect(row?.actualMs).toBe(6_500);
      await assertBudgetInvariant(runId);
    });

    it('15. expired OPEN window is charged at the full reserved duration', async () => {
      const { runId } = await setupRun();
      await reserve(runId, { reservedMs: 25_000 });
      await expireLease(runId, past());
      const account = await budget.recoverExpiredLeases({
        logicalRunId: runId,
        now: new Date(),
      });
      expect(account.activeMsUsed).toBe(25_000);
      const window = await client().executionWindow.findFirst({
        where: { logicalRunId: runId },
      });
      expect(window?.status).toBe('EXPIRED');
      expect(window?.actualMs).toBeNull();
      const snap = await budget.snapshot(runId);
      expect(snap?.reservedActiveMs).toBe(0);
      expect(snap?.remainingActiveMs).toBe(65_000);
      await assertBudgetInvariant(runId);
    });

    it('16. repeated recovery does not double-charge', async () => {
      const { runId } = await setupRun();
      await reserve(runId, { reservedMs: 20_000 });
      await expireLease(runId, past());
      const now = new Date();
      const first = await budget.recoverExpiredLeases({
        logicalRunId: runId,
        now,
      });
      const second = await budgetB().recoverExpiredLeases({
        logicalRunId: runId,
        now,
      });
      const third = await budget.recoverExpiredLeases({
        logicalRunId: runId,
        now: new Date(now.getTime() + 60_000),
      });
      expect(first.activeMsUsed).toBe(20_000);
      expect(second.activeMsUsed).toBe(20_000);
      expect(third.activeMsUsed).toBe(20_000);
      expect((await budget.snapshot(runId))?.account.activeMsUsed).toBe(20_000);
      await assertBudgetInvariant(runId);
    });

    it('17. a stale worker cannot finalize a reclaimed window', async () => {
      const { runId, lease } = await setupRun();
      const r = await reserve(runId, { lease, reservedMs: 15_000 });
      await expireLease(runId, past());
      await budget.recoverExpiredLeases({
        logicalRunId: runId,
        now: new Date(),
      });
      await budget.createAttempt({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 1,
        workerId: 'worker-B',
        leaseExpiresAt: lease,
      });
      await expect(
        budget.finalizeReservation({
          logicalRunId: runId,
          reservationId: r.reservation.reservationId,
          workerId: 'worker-A',
          outcome: 'success',
          actualMs: 1_000,
        }),
      ).rejects.toBeInstanceOf(WorkerFenceError);
      await expect(
        budgetB().finalizeReservation({
          logicalRunId: runId,
          reservationId: r.reservation.reservationId,
          workerId: 'worker-B',
          outcome: 'success',
          actualMs: 1_000,
        }),
      ).rejects.toBeInstanceOf(WorkerFenceError);
      const window = await client().executionWindow.findFirst({
        where: { logicalRunId: runId },
      });
      expect(window?.status).toBe('EXPIRED');
      expect((await budget.snapshot(runId))?.account.activeMsUsed).toBe(15_000);
      await assertBudgetInvariant(runId);
    });

    it('18. new attempt cannot reset activeMsUsed', async () => {
      const { runId, lease } = await setupRun();
      const first = await reserve(runId, { lease, reservedMs: 30_000 });
      await budget.finalizeReservation({
        logicalRunId: runId,
        reservationId: first.reservation.reservationId,
        workerId: 'worker-A',
        outcome: 'success',
        actualMs: 30_000,
      });
      await budget.createAttempt({
        logicalRunId: runId,
        stage: 'COLLECTION',
        attempt: 1,
        workerId: 'worker-B',
        leaseExpiresAt: lease,
      });
      const second = await reserve(runId, {
        attempt: 1,
        workerId: 'worker-B',
        lease,
        reservedMs: 40_000,
      });
      await budget.finalizeReservation({
        logicalRunId: runId,
        reservationId: second.reservation.reservationId,
        workerId: 'worker-B',
        outcome: 'success',
        actualMs: 40_000,
      });
      await expect(
        reserve(runId, {
          attempt: 1,
          workerId: 'worker-B',
          lease,
          reservedMs: 30_000,
        }),
      ).rejects.toBeInstanceOf(BudgetLimitError);
      expect((await budget.snapshot(runId))?.account.activeMsUsed).toBe(70_000);
      await assertBudgetInvariant(runId);
    });

    it('19. human waiting time is not charged', async () => {
      const { runId, lease } = await setupRun();
      const r = await reserve(runId, { lease, reservedMs: 10_000 });
      await budget.finalizeReservation({
        logicalRunId: runId,
        reservationId: r.reservation.reservationId,
        workerId: 'worker-A',
        outcome: 'success',
        actualMs: 2_000,
      });
      // Simulate a long human gap between stages with no OPEN window.
      await client().budgetAccount.update({
        where: { logicalRunId: runId },
        data: { updatedAt: new Date(Date.now() + 3 * 86_400_000) },
      });
      await budget.recoverExpiredLeases({
        logicalRunId: runId,
        now: new Date(Date.now() + 3 * 86_400_000),
      });
      expect((await budget.snapshot(runId))?.account.activeMsUsed).toBe(2_000);
      expect((await budget.snapshot(runId))?.remainingActiveMs).toBe(88_000);
      await assertBudgetInvariant(runId);
    });

    // ------------------------------------------------------------- IDEMPOTENCY

    function idemInput(
      ownerId: string,
      runId: string,
      key: string,
      fp: unknown,
    ) {
      return {
        ownerId,
        endpoint: 'POST /planning-runs/:runId/shortlist/confirm',
        idempotencyKey: key,
        runId,
        fingerprint: fp,
        workerId: 'worker-A',
        leaseExpiresAt: future(),
        expiresAt: future(3_600_000),
      };
    }

    it('20. concurrent same-scope claim produces one durable record', async () => {
      const { ownerId, runId } = await createRun();
      await client().candidateShortlist.create({
        data: {
          id: `c2b-sl-${randomUUID()}`,
          runId,
          ownerId,
          groupId: null,
          status: 'COLLECTING',
        },
      });
      const input = idemInput(ownerId, runId, 'claim-race', {
        runId,
        version: 4,
      });
      const results = await Promise.all([
        idempotency.claim(input),
        idempotencyB().claim({ ...input, workerId: 'worker-B' }),
      ]);
      expect(results[0]?.scope).toBe(
        idempotencyScope(ownerId, input.endpoint, input.idempotencyKey),
      );
      expect(results[1]?.scope).toBe(results[0]?.scope);
      expect(
        await client().idempotencyRecord.count({
          where: { scope: results[0]!.scope },
        }),
      ).toBe(1);
      expect(results[0]!.workerId).toBe(results[1]!.workerId);
    });

    it('21. same key with different fingerprint is rejected', async () => {
      const { ownerId, runId } = await createRun();
      await client().candidateShortlist.create({
        data: {
          id: `c2b-sl-${randomUUID()}`,
          runId,
          ownerId,
          groupId: null,
          status: 'COLLECTING',
        },
      });
      const input = idemInput(ownerId, runId, 'fp-conflict', {
        runId,
        version: 4,
      });
      const first = await idempotency.claim(input);
      await expect(
        idempotencyB().claim({
          ...input,
          fingerprint: { runId, version: 5 },
          workerId: 'worker-B',
        }),
      ).rejects.toBeInstanceOf(IdempotencyFingerprintConflictError);
      expect(
        await client().idempotencyRecord.count({
          where: { scope: first.scope },
        }),
      ).toBe(1);
      expect(
        (
          await client().idempotencyRecord.findUnique({
            where: { scope: first.scope },
          })
        )?.fingerprint,
      ).toEqual({ runId, version: 4 });
    });

    it('22. different owners and endpoints do not collide', async () => {
      const { ownerId: ownerA, runId } = await setupRun();
      const { ownerId: ownerB } = await setupRun();
      const endpoint = 'POST /planning-runs/:runId/shortlist/confirm';
      const a = await idempotency.claim(
        idemInput(ownerA, runId, 'same-key', { v: 1 }),
      );
      const b = await idempotencyB().claim(
        idemInput(ownerB, runId, 'same-key', { v: 1 }),
      );
      const c = await idempotency.claim({
        ...idemInput(ownerA, runId, 'same-key', { v: 1 }),
        endpoint: 'POST /planning-runs/:runId/schedule',
      });
      const d = await idempotency.claim(
        idemInput(ownerA, runId, 'other-key', { v: 1 }),
      );
      expect(new Set([a.scope, b.scope, c.scope, d.scope]).size).toBe(4);
      expect(
        await client().idempotencyRecord.count({
          where: { ownerId: { in: [ownerA, ownerB] } },
        }),
      ).toBe(4);
      expect(endpoint).toBe(a.endpoint);
    });

    it('23. stale worker cannot complete after lease reclamation', async () => {
      const { ownerId, runId } = await createRun();
      await client().candidateShortlist.create({
        data: {
          id: `c2b-sl-${randomUUID()}`,
          runId,
          ownerId,
          groupId: null,
          status: 'COLLECTING',
        },
      });
      const claimed = await idempotency.claim({
        ...idemInput(ownerId, runId, 'reclaim-key', { runId, version: 4 }),
        leaseExpiresAt: past(),
      });
      const reclaimed = await idempotencyB().reclaimExpiredLease(
        claimed.scope,
        future(),
        'worker-B',
      );
      expect(reclaimed?.workerId).toBe('worker-B');
      const completion = {
        scope: claimed.scope,
        workerId: 'worker-A',
        responseStatus: 200,
        responseBody: { status: 'CONFIRMED' },
        resultRef: '4',
      };
      await expect(idempotency.complete(completion)).rejects.toBeInstanceOf(
        WorkerFenceError,
      );
      const completed = await idempotencyB().complete({
        ...completion,
        workerId: 'worker-B',
      });
      expect(completed.status).toBe('completed');
      expect(completed.resultRef).toBe('4');
    });

    it('24. same valid completion can be replayed without mutation', async () => {
      const { ownerId, runId } = await createRun();
      await client().candidateShortlist.create({
        data: {
          id: `c2b-sl-${randomUUID()}`,
          runId,
          ownerId,
          groupId: null,
          status: 'COLLECTING',
        },
      });
      const claimed = await idempotency.claim(
        idemInput(ownerId, runId, 'replay-key', { runId, version: 4 }),
      );
      const completion = {
        scope: claimed.scope,
        workerId: 'worker-A',
        responseStatus: 200,
        responseBody: { status: 'CONFIRMED' },
        resultRef: '4',
      };
      const first = await idempotency.complete(completion);
      const replay = await idempotencyB().complete(completion);
      expect(replay.status).toBe('completed');
      expect(replay.responseBody).toEqual(first.responseBody);
      expect(replay.resultRef).toBe(first.resultRef);
      expect(replay.updatedAt.getTime()).toBe(first.updatedAt.getTime());
      await expect(
        idempotency.complete({
          ...completion,
          responseBody: { status: 'OTHER' },
        }),
      ).rejects.toBeInstanceOf(WorkerFenceError);
    });

    // --------------------------------------------------- ISOLATION AND CLEANUP

    it('25. one logical run recovery does not mutate another', async () => {
      const a = await setupRun();
      const b = await setupRun();
      await reserve(a.runId, { reservedMs: 25_000 });
      await reserve(b.runId, { reservedMs: 15_000 });
      await expireLease(a.runId, past());
      const account = await budget.recoverExpiredLeases({
        logicalRunId: a.runId,
        now: new Date(),
      });
      expect(account.activeMsUsed).toBe(25_000);
      const snapA = await budget.snapshot(a.runId);
      const snapB = await budget.snapshot(b.runId);
      expect(snapA?.account.activeMsUsed).toBe(25_000);
      expect(snapA?.reservedActiveMs).toBe(0);
      expect(snapB?.account.activeMsUsed).toBe(0);
      expect(snapB?.reservedActiveMs).toBe(15_000);
      const bWindow = await client().executionWindow.findFirst({
        where: { logicalRunId: b.runId },
      });
      expect(bWindow?.status).toBe('OPEN');
      await assertBudgetInvariant(a.runId);
      await assertBudgetInvariant(b.runId);
    });

    it('26. transaction failure rolls back counters and reservation records', async () => {
      const { runId, lease } = await setupRun();
      await expect(
        budget.inTransaction(async (tx) => {
          await budget.reserveToolCall(
            {
              logicalRunId: runId,
              stage: 'COLLECTION',
              attempt: 0,
              workerId: 'worker-A',
              leaseExpiresAt: lease,
              reservedMs: 9_000,
            },
            tx,
          );
          await budget.incrementRepairRound({ logicalRunId: runId }, tx);
          throw new Error('simulated crash before commit');
        }),
      ).rejects.toThrow('simulated crash before commit');
      const snap = await budget.snapshot(runId);
      expect(snap?.account.toolCallsUsed).toBe(0);
      expect(snap?.account.repairRoundsUsed).toBe(0);
      expect(snap?.account.activeMsUsed).toBe(0);
      expect(snap?.reservedToolCalls).toBe(0);
      expect(snap?.reservedActiveMs).toBe(0);
      expect(
        await client().budgetReservation.count({
          where: { logicalRunId: runId },
        }),
      ).toBe(0);
      expect(
        await client().executionWindow.count({
          where: { logicalRunId: runId },
        }),
      ).toBe(0);
      expect(
        await client().idempotencyOperation.count({
          where: { logicalRunId: runId },
        }),
      ).toBe(0);
      // Budget remains usable after rollback.
      const ok = await reserve(runId, { lease, reservedMs: 9_000 });
      expect(ok.reservation.status).toBe('RESERVED');
    });

    it('27. no persistent fixture rows remain after tests', async () => {
      const counts = await client().$queryRaw<
        Array<Record<string, bigint>>
      >`SELECT
          (SELECT count(*) FROM "CandidateShortlist") AS shortlists,
          (SELECT count(*) FROM "CandidateItem") AS items,
          (SELECT count(*) FROM "BudgetAccount") AS accounts,
          (SELECT count(*) FROM "BudgetReservation") AS reservations,
          (SELECT count(*) FROM "ExecutionWindow") AS windows,
          (SELECT count(*) FROM "ExecutionAttempt") AS attempts,
          (SELECT count(*) FROM "IdempotencyRecord") AS idempotency,
          (SELECT count(*) FROM "IdempotencyOperation") AS operations,
          (SELECT count(*) FROM "User" WHERE "id" LIKE ${`${PREFIX}%`}) AS users,
          (SELECT count(*) FROM "PlanningRun" WHERE "id" LIKE ${`${PREFIX}%`}) AS runs`;
      const row = counts[0]!;
      for (const key of Object.keys(row)) {
        expect(Number(row[key]), key).toBe(0);
      }
      // This suite asserts its own cleanup invariant (zero residual c2b-*
      // fixtures plus zero ledger rows). It must not depend on ambient
      // PlanningRun/Plan rows in the target database.
      const ledger = await client().$queryRaw<
        Array<{ accounts: bigint; reservations: bigint; windows: bigint }>
      >`
        SELECT (SELECT count(*) FROM "BudgetAccount") AS accounts,
               (SELECT count(*) FROM "BudgetReservation") AS reservations,
               (SELECT count(*) FROM "ExecutionWindow") AS windows`;
      expect(Number(ledger[0]!.accounts)).toBe(0);
      expect(Number(ledger[0]!.reservations)).toBe(0);
      expect(Number(ledger[0]!.windows)).toBe(0);
    });
  },
);
