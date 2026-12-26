import type { PrismaClientSource } from '../../../places/repositories/prisma-client.js';
import {
  BUDGET_LIMITS,
  BudgetLimitError,
  InvalidLedgerRequestError,
  WorkerFenceError,
  type BudgetAccountRecord,
  type BudgetSnapshot,
  type BudgetReservationRecord,
  type ExpiredLeaseRecovery,
  type ExecutionAttemptRecord,
  type RepairRoundRequest,
  type RepairRoundResult,
  type ReservationFinalization,
  type ReservationRequest,
  type ReservationResult,
} from '../../persistence.types.js';
import type { BudgetPersistenceRepository } from '../budget-ledger.port.js';
import {
  asDbClient,
  isUniqueViolation,
  toAccount,
  toAttempt,
  toReservation,
  toWindow,
  type DbClient,
} from './prisma-mappers.js';

const VALID_STAGES = ['COLLECTION', 'SCHEDULE'] as const;

function assertRequestDomain(input: {
  stage: string;
  attempt: number;
  reservedMs?: number;
  leaseExpiresAt?: Date;
}): void {
  if (!VALID_STAGES.includes(input.stage as (typeof VALID_STAGES)[number])) {
    throw new InvalidLedgerRequestError(`unknown stage ${input.stage}`);
  }
  if (!Number.isInteger(input.attempt) || input.attempt < 0) {
    throw new InvalidLedgerRequestError(
      'attempt must be a non-negative integer',
    );
  }
  if (
    input.reservedMs !== undefined &&
    (!Number.isInteger(input.reservedMs) ||
      input.reservedMs <= 0 ||
      input.reservedMs > BUDGET_LIMITS.MAX_ACTIVE_MS)
  ) {
    throw new InvalidLedgerRequestError(
      `reservedMs must be an integer in 1..${BUDGET_LIMITS.MAX_ACTIVE_MS}`,
    );
  }
  if (
    input.leaseExpiresAt !== undefined &&
    (!(input.leaseExpiresAt instanceof Date) ||
      Number.isNaN(input.leaseExpiresAt.getTime()))
  ) {
    throw new InvalidLedgerRequestError('leaseExpiresAt must be a valid Date');
  }
}

/// Serialization anchor for every cumulative budget mutation:
///   1. BudgetAccount (SELECT ... FOR UPDATE) — FIRST, always
///   2. IdempotencyOperation / ExecutionAttempt (lookups by unique key)
///   3. BudgetReservation / ExecutionWindow (conditional update by id/key)
///
/// No operation locks BudgetReservation or ExecutionWindow first, so cycles
/// between account, reservations, windows and attempts cannot occur.
///
/// Tool-call and active-time counters are charged through exactly one model:
/// `toolCallsUsed + count(status='RESERVED')` and
/// `activeMsUsed + sum(status='OPEN').reservedMs` under the account row lock.
/// Normal finalization charges the measured actualMs and releases only the
/// unused portion; expired reservations/windows are charged conservatively
/// once by request-triggered recovery.
export class PrismaBudgetPersistenceRepository implements BudgetPersistenceRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

  /// Synchronous acquisition helper: BudgetAccount row lock is always first.
  async getOrCreateAccount(logicalRunId: string): Promise<BudgetAccountRecord> {
    const client = this.clientSource();
    try {
      const row = await client.budgetAccount.create({
        data: { logicalRunId },
      });
      return toAccount(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        const row = await client.budgetAccount.findUnique({
          where: { logicalRunId },
        });
        if (row !== null) return toAccount(row);
      }
      throw error;
    }
  }

  async lockAccount(
    client: unknown,
    logicalRunId: string,
  ): Promise<BudgetAccountRecord | null> {
    const tx = asDbClient(client);
    const rows = await tx.$queryRaw<
      Array<{
        logicalRunId: string;
        toolCallsUsed: number;
        repairRoundsUsed: number;
        activeMsUsed: number;
        nextToolSeq: number;
        nextWindowSeq: number;
        status: string;
        createdAt: Date;
        updatedAt: Date;
      }>
    >`SELECT * FROM "BudgetAccount" WHERE "logicalRunId" = ${logicalRunId} FOR UPDATE`;
    return rows.length === 0 ? null : toAccount(rows[0]!);
  }

  /// Read-only budget snapshot under the BudgetAccount row lock.
  async snapshot(
    logicalRunId: string,
    client?: unknown,
  ): Promise<BudgetSnapshot | null> {
    const run = async (tx: DbClient): Promise<BudgetSnapshot | null> => {
      const locked = await this.lockAccount(tx, logicalRunId);
      if (locked === null) return null;
      const account = await this.recoverExpiredLeases(
        { logicalRunId, now: new Date() },
        tx,
      );
      const reservedCalls = await tx.budgetReservation.count({
        where: { logicalRunId, status: 'RESERVED' },
      });
      const openWindows = await tx.executionWindow.findMany({
        where: { logicalRunId, status: 'OPEN' },
        select: { reservedMs: true },
      });
      const reservedActiveMs = openWindows.reduce(
        (sum, w) => sum + w.reservedMs,
        0,
      );
      return {
        account,
        reservedToolCalls: reservedCalls,
        reservedActiveMs,
        remainingToolCalls: Math.max(
          0,
          BUDGET_LIMITS.MAX_TOOL_CALLS - account.toolCallsUsed - reservedCalls,
        ),
        remainingRepairRounds: Math.max(
          0,
          BUDGET_LIMITS.MAX_REPAIR_ROUNDS - account.repairRoundsUsed,
        ),
        remainingActiveMs: Math.max(
          0,
          BUDGET_LIMITS.MAX_ACTIVE_MS - account.activeMsUsed - reservedActiveMs,
        ),
      };
    };
    return client === undefined
      ? this.clientSource().$transaction(run)
      : run(asDbClient(client));
  }

  /// Explicit transaction boundary for multi-step ledger operations.
  async inTransaction<T>(work: (client: unknown) => Promise<T>): Promise<T> {
    return this.clientSource().$transaction((tx) => work(tx));
  }

  /// Recovers all expired leases of ONE logical run under the account row
  /// lock. Idempotent by status transitions: a row is charged at most once.
  /// Returns the account snapshot (not the internal recovery rows).
  async recoverExpiredLeases(
    input: ExpiredLeaseRecovery,
    client?: unknown,
  ): Promise<BudgetAccountRecord> {
    const run = async (tx: DbClient): Promise<BudgetAccountRecord> => {
      // 1. BudgetAccount row lock — serialization anchor.
      const locked = await this.lockAccount(tx, input.logicalRunId);
      if (locked === null) {
        throw new WorkerFenceError(
          `BudgetAccount missing: ${input.logicalRunId}`,
        );
      }
      // 2. Expired OPEN windows: charge full reservedMs once, mark EXPIRED.
      const windows = await tx.executionWindow.updateManyAndReturn({
        where: {
          logicalRunId: input.logicalRunId,
          status: 'OPEN',
          leaseExpiresAt: { lte: input.now },
        },
        data: { status: 'EXPIRED' },
      });
      // 3. Expired RESERVED tool calls: conservatively consumed.
      const expiredReservations =
        await tx.budgetReservation.updateManyAndReturn({
          where: {
            logicalRunId: input.logicalRunId,
            status: 'RESERVED',
            leaseExpiresAt: { lte: input.now },
          },
          data: {
            status: 'FINALIZED',
            outcome: 'interrupted',
            leaseExpiresAt: input.now,
          },
        });
      const reservationsCharged = expiredReservations.length;
      const charge = windows.reduce((sum, w) => sum + w.reservedMs, 0);
      if (reservationsCharged > 0 || charge > 0) {
        return toAccount(
          await tx.budgetAccount.update({
            where: { logicalRunId: input.logicalRunId },
            data: {
              toolCallsUsed: { increment: reservationsCharged },
              ...(charge > 0 ? { activeMsUsed: { increment: charge } } : {}),
            },
          }),
        );
      }
      return locked;
    };
    return client === undefined
      ? this.clientSource().$transaction(run)
      : run(asDbClient(client));
  }

  async reserveToolCall(
    request: ReservationRequest,
    client?: unknown,
  ): Promise<ReservationResult> {
    assertRequestDomain(request);
    if (!request.workerId) {
      throw new InvalidLedgerRequestError('workerId is required');
    }
    const run = async (tx: DbClient): Promise<ReservationResult> => {
      // 1. BudgetAccount FOR UPDATE + lazy recovery of expired leases.
      const locked = await this.lockAccount(tx, request.logicalRunId);
      if (locked === null) {
        throw new WorkerFenceError(
          `BudgetAccount missing: ${request.logicalRunId}`,
        );
      }
      const account = await this.recoverExpiredLeases(
        { logicalRunId: request.logicalRunId, now: new Date() },
        tx,
      );
      // 2. Fencing: caller must own the current non-expired ExecutionAttempt
      //    for (logicalRunId, stage, attempt).
      const activeAttempt = await tx.executionAttempt.findUnique({
        where: {
          logicalRunId_stage_attempt: {
            logicalRunId: request.logicalRunId,
            stage: request.stage,
            attempt: request.attempt,
          },
        },
      });
      if (
        activeAttempt === null ||
        activeAttempt.workerId !== request.workerId ||
        activeAttempt.status !== 'STARTED' ||
        activeAttempt.leaseExpiresAt <= new Date()
      ) {
        throw new WorkerFenceError(
          'Reservation worker is not the current owner',
        );
      }
      // 3. Budget checks BEFORE authorization; no counters mutated yet.
      const reservedCalls = await tx.budgetReservation.count({
        where: { logicalRunId: request.logicalRunId, status: 'RESERVED' },
      });
      if (
        account.toolCallsUsed + reservedCalls >=
        BUDGET_LIMITS.MAX_TOOL_CALLS
      ) {
        throw new BudgetLimitError(
          'tool-calls',
          'Tool-call budget exhausted (12)',
        );
      }
      const openWindows = await tx.executionWindow.findMany({
        where: { logicalRunId: request.logicalRunId, status: 'OPEN' },
        select: { reservedMs: true },
      });
      const reservedMs = openWindows.reduce((sum, w) => sum + w.reservedMs, 0);
      if (
        account.activeMsUsed + reservedMs + request.reservedMs >
        BUDGET_LIMITS.MAX_ACTIVE_MS
      ) {
        throw new BudgetLimitError(
          'active-ms',
          'Active execution budget exhausted (90000 ms)',
        );
      }
      const seq = request.seq ?? account.nextToolSeq;
      const windowSeq = request.windowSeq ?? account.nextWindowSeq;
      if (
        !Number.isInteger(seq) ||
        seq < 1 ||
        !Number.isInteger(windowSeq) ||
        windowSeq < 1
      ) {
        throw new InvalidLedgerRequestError(
          'seq/windowSeq must be positive integers',
        );
      }
      // 4. Persist reservation + window + sequence advance under the lock.
      //    No counter increment yet: OPEN/reserved rows represent the hold.
      const reservation = await tx.budgetReservation.create({
        data: {
          logicalRunId: request.logicalRunId,
          stage: request.stage,
          attempt: request.attempt,
          seq,
          workerId: request.workerId,
          leaseExpiresAt: request.leaseExpiresAt,
        },
      });
      const window = await tx.executionWindow.create({
        data: {
          logicalRunId: request.logicalRunId,
          stage: request.stage,
          attempt: request.attempt,
          seq: windowSeq,
          workerId: request.workerId,
          reservedMs: request.reservedMs,
          leaseExpiresAt: request.leaseExpiresAt,
        },
      });
      const updatedAccount = toAccount(
        await tx.budgetAccount.update({
          where: { logicalRunId: request.logicalRunId },
          data: {
            nextToolSeq: locked.nextToolSeq + 1,
            nextWindowSeq: locked.nextWindowSeq + 1,
          },
        }),
      );
      return {
        account: updatedAccount,
        reservation: toReservation(reservation),
        window: toWindow(window),
      };
    };
    try {
      return client === undefined
        ? await this.clientSource().$transaction(run)
        : await run(asDbClient(client));
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new WorkerFenceError('Duplicate logical reservation identity');
      }
      throw error;
    }
  }

  /// Validates the worker fencing token and settles an OPEN window exactly
  /// once. Idempotent for the same valid owner + same final result; any
  /// conflicting finalization or stale worker is rejected deterministically.
  async finalizeReservation(
    input: ReservationFinalization,
    client?: unknown,
  ): Promise<BudgetReservationRecord> {
    assertRequestDomain({ stage: 'COLLECTION', attempt: 0 });
    if (!Number.isInteger(input.actualMs) || input.actualMs < 0) {
      throw new InvalidLedgerRequestError(
        'actualMs must be a non-negative integer',
      );
    }
    const run = async (tx: DbClient): Promise<BudgetReservationRecord> => {
      // 1. BudgetAccount row lock first.
      const locked = await this.lockAccount(tx, input.logicalRunId);
      if (locked === null) {
        throw new WorkerFenceError(
          `BudgetAccount missing: ${input.logicalRunId}`,
        );
      }
      // 2. Validate worker fencing against the reservation and its attempt.
      const current = await tx.budgetReservation.findUnique({
        where: { reservationId: input.reservationId },
      });
      if (current === null || current.workerId !== input.workerId) {
        throw new WorkerFenceError(
          'Reservation worker does not match fencing token',
        );
      }
      const attempt = await tx.executionAttempt.findUnique({
        where: {
          logicalRunId_stage_attempt: {
            logicalRunId: current.logicalRunId,
            stage: current.stage,
            attempt: current.attempt,
          },
        },
      });
      if (
        attempt === null ||
        attempt.workerId !== input.workerId ||
        attempt.status !== 'STARTED' ||
        attempt.leaseExpiresAt <= new Date()
      ) {
        throw new WorkerFenceError('Fencing token superseded or expired');
      }
      // 3. Idempotent replay or deterministic conflict.
      if (current.status === 'FINALIZED') {
        if (
          current.outcome === input.outcome &&
          (await this.sameWindowFinalization(tx, current, input))
        ) {
          return toReservation(current);
        }
        throw new WorkerFenceError(
          'Conflicting finalization of a settled reservation',
        );
      }
      if (current.status !== 'RESERVED') {
        throw new WorkerFenceError('Reservation is not in RESERVED state');
      }
      const window = await tx.executionWindow.findFirst({
        where: {
          logicalRunId: current.logicalRunId,
          stage: current.stage,
          attempt: current.attempt,
          seq: current.seq,
          workerId: input.workerId,
          status: 'OPEN',
        },
      });
      if (window === null) {
        throw new WorkerFenceError('No OPEN execution window for reservation');
      }
      if (window.leaseExpiresAt <= new Date()) {
        throw new WorkerFenceError(
          'Execution window lease expired before finalization',
        );
      }
      const stillOpen = await tx.executionWindow.findUnique({
        where: { id: window.id },
      });
      if (stillOpen === null || stillOpen.status !== 'OPEN') {
        throw new WorkerFenceError(
          'Execution window lease expired before finalization',
        );
      }
      if (input.actualMs > window.reservedMs) {
        throw new InvalidLedgerRequestError(
          'actualMs exceeds reserved window; obtain another reservation',
        );
      }
      // 4. Conditional updates; charge measured activeMs (<= reservedMs).
      const updatedWindow = await tx.executionWindow.updateMany({
        where: { id: window.id, status: 'OPEN', workerId: input.workerId },
        data: { status: 'CLOSED', actualMs: input.actualMs },
      });
      if (updatedWindow.count !== 1) {
        throw new WorkerFenceError('Execution window was concurrently settled');
      }
      await tx.budgetAccount.update({
        where: { logicalRunId: input.logicalRunId },
        data: { toolCallsUsed: { increment: 1 } },
      });
      const updatedReservation = await tx.budgetReservation.updateMany({
        where: {
          reservationId: input.reservationId,
          status: 'RESERVED',
          workerId: input.workerId,
        },
        data: { status: 'FINALIZED', outcome: input.outcome },
      });
      if (updatedReservation.count !== 1) {
        throw new WorkerFenceError('Reservation was concurrently settled');
      }
      // activeMsUsed has not been charged for this OPEN window yet; charge
      // only the locally measured active duration, releasing the unused hold.
      if (input.actualMs !== 0) {
        await tx.budgetAccount.update({
          where: { logicalRunId: input.logicalRunId },
          data: { activeMsUsed: { increment: input.actualMs } },
        });
      }
      const finalAccount = await tx.budgetAccount.findUnique({
        where: { logicalRunId: input.logicalRunId },
      });
      if (finalAccount === null || finalAccount.activeMsUsed < 0) {
        throw new WorkerFenceError('Budget counter invariant violated');
      }
      return toReservation(
        (await tx.budgetReservation.findUnique({
          where: { reservationId: input.reservationId },
        }))!,
      );
    };
    return client === undefined
      ? this.clientSource().$transaction(run)
      : run(asDbClient(client));
  }

  private async sameWindowFinalization(
    tx: DbClient,
    reservation: {
      logicalRunId: string;
      stage: string;
      attempt: number;
      seq: number;
      workerId: string;
    },
    input: ReservationFinalization,
  ): Promise<boolean> {
    const window = await tx.executionWindow.findFirst({
      where: {
        logicalRunId: reservation.logicalRunId,
        stage: reservation.stage,
        attempt: reservation.attempt,
        seq: reservation.seq,
        workerId: reservation.workerId,
      },
    });
    return (
      window !== null &&
      window.status === 'CLOSED' &&
      window.actualMs === input.actualMs
    );
  }

  async incrementRepairRound(
    input: RepairRoundRequest,
    client?: unknown,
  ): Promise<RepairRoundResult> {
    if (input.operationId !== undefined && !input.operationId) {
      throw new InvalidLedgerRequestError('operationId must be non-empty');
    }
    const run = async (tx: DbClient): Promise<RepairRoundResult> => {
      // 1. BudgetAccount row lock first (plus idempotent recovery).
      const locked = await this.lockAccount(tx, input.logicalRunId);
      if (locked === null) {
        throw new WorkerFenceError(
          `BudgetAccount missing: ${input.logicalRunId}`,
        );
      }
      const account = await this.recoverExpiredLeases(
        { logicalRunId: input.logicalRunId, now: new Date() },
        tx,
      );
      // 2. Duplicate repair-operation identity is replayed without mutation.
      if (input.operationId !== undefined) {
        const existing = await tx.idempotencyOperation.findUnique({
          where: {
            logicalRunId_operationId: {
              logicalRunId: input.logicalRunId,
              operationId: input.operationId,
            },
          },
        });
        if (existing !== null) {
          return { status: 'duplicate', account: toAccount(account) };
        }
      }
      // 3. Fencing of the current execution attempt (before limit check).
      if (
        input.stage !== undefined ||
        input.attempt !== undefined ||
        input.workerId !== undefined
      ) {
        assertRequestDomain({
          stage: input.stage ?? 'COLLECTION',
          attempt: input.attempt ?? 0,
        });
        const attempt = await tx.executionAttempt.findUnique({
          where: {
            logicalRunId_stage_attempt: {
              logicalRunId: input.logicalRunId,
              stage: input.stage ?? 'COLLECTION',
              attempt: input.attempt ?? 0,
            },
          },
        });
        if (
          attempt === null ||
          attempt.workerId !== input.workerId ||
          attempt.status !== 'STARTED' ||
          attempt.leaseExpiresAt <= new Date()
        ) {
          return {
            status: 'invalid-ownership-or-state',
            account: toAccount(account),
          };
        }
      }
      // 4. Reject at the limit without mutating the counter.
      if (account.repairRoundsUsed >= BUDGET_LIMITS.MAX_REPAIR_ROUNDS) {
        return { status: 'limit-reached', account: toAccount(account) };
      }
      const updated = await tx.budgetAccount.update({
        where: { logicalRunId: input.logicalRunId },
        data: { repairRoundsUsed: { increment: 1 } },
      });
      if (input.operationId !== undefined) {
        await tx.idempotencyOperation.create({
          data: {
            logicalRunId: input.logicalRunId,
            operationId: input.operationId,
            operationType: 'repair-round',
          },
        });
      }
      return { status: 'accepted', account: toAccount(updated) };
    };
    try {
      return client === undefined
        ? await this.clientSource().$transaction(run)
        : await run(asDbClient(client));
    } catch (error) {
      if (isUniqueViolation(error)) {
        const account = await this.lockAccount(
          this.clientSource(),
          input.logicalRunId,
        );
        if (account !== null) {
          return { status: 'duplicate', account };
        }
      }
      throw error;
    }
  }

  async createAttempt(
    input: {
      logicalRunId: string;
      stage: string;
      attempt: number;
      workerId: string;
      idempotencyScope?: string | null;
      leaseExpiresAt: Date;
    },
    client?: unknown,
  ): Promise<ExecutionAttemptRecord> {
    assertRequestDomain(input);
    const run = async (tx: DbClient): Promise<ExecutionAttemptRecord> => {
      // 1. BudgetAccount row lock first.
      const locked = await this.lockAccount(tx, input.logicalRunId);
      if (locked === null) {
        throw new WorkerFenceError(
          `BudgetAccount missing: ${input.logicalRunId}`,
        );
      }
      const row = await tx.executionAttempt.create({
        data: {
          logicalRunId: input.logicalRunId,
          stage: input.stage,
          attempt: input.attempt,
          workerId: input.workerId,
          idempotencyScope: input.idempotencyScope ?? null,
          leaseExpiresAt: input.leaseExpiresAt,
        },
      });
      return toAttempt(row);
    };
    try {
      return client === undefined
        ? await this.clientSource().$transaction(run)
        : await run(asDbClient(client));
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new WorkerFenceError('Duplicate execution attempt identity');
      }
      throw error;
    }
  }
}
