import type { PrismaClientSource } from '../../../places/repositories/prisma-client.js';
import {
  WorkerFenceError,
  type BudgetAccountRecord,
  type BudgetReservationRecord,
  type ExpiredLeaseRecovery,
  type ExecutionAttemptRecord,
  type ExecutionWindowRecord,
  type RepairRoundRequest,
  type ReservationFinalization,
  type ReservationRequest,
  type ReservationResult,
} from '../../persistence.types.js';
import type { BudgetPersistenceRepository } from '../repository.interfaces.js';
import {
  asDbClient,
  isUniqueViolation,
  toAccount,
  toAttempt,
  toReservation,
  toWindow,
  type DbClient,
} from './prisma-mappers.js';

/// Durable budget accounting primitives.
///
/// This class does NOT enforce the 12-call, 90-second or two-repair-round
/// policy and is never called by AgentLoop in C2-A. It only provides row
/// locking, atomic reservation creation, fencing checks and lease recovery
/// primitives for C2-B.
export class PrismaBudgetPersistenceRepository implements BudgetPersistenceRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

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

  /// Single counting point: SELECT ... FOR UPDATE on BudgetAccount serializes
  /// both counter increments and sequence allocation. The unique reservation
  /// key additionally blocks duplicate logical dispatch identities.
  async reserveToolCall(
    request: ReservationRequest,
    client?: unknown,
  ): Promise<ReservationResult> {
    const run = async (tx: DbClient): Promise<ReservationResult> => {
      const locked = await this.lockAccount(tx, request.logicalRunId);
      if (locked === null) {
        throw new WorkerFenceError(
          `BudgetAccount missing: ${request.logicalRunId}`,
        );
      }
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
        activeAttempt.leaseExpiresAt <= new Date()
      ) {
        throw new WorkerFenceError(
          'Reservation worker is not the current owner',
        );
      }
      const seq = request.windowSeq ?? locked.nextToolSeq;
      const windowSeq = request.windowSeq ?? locked.nextWindowSeq;
      const account = await tx.budgetAccount.update({
        where: { logicalRunId: request.logicalRunId },
        data: {
          toolCallsUsed: { increment: 1 },
          activeMsUsed: { increment: request.reservedMs },
          nextToolSeq: locked.nextToolSeq + 1,
          nextWindowSeq: locked.nextWindowSeq + 1,
        },
      });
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
      return {
        account: toAccount(account),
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

  /// Fencing check: only the worker whose token owns the reservation and whose
  /// lease has not expired may settle it.
  async finalizeReservation(
    input: ReservationFinalization,
    client?: unknown,
  ): Promise<BudgetReservationRecord> {
    const run = async (tx: DbClient): Promise<BudgetReservationRecord> => {
      const locked = await this.lockAccount(tx, input.logicalRunId);
      if (locked === null) {
        throw new WorkerFenceError(
          `BudgetAccount missing: ${input.logicalRunId}`,
        );
      }
      const current = await tx.budgetReservation.findUnique({
        where: { reservationId: input.reservationId },
      });
      if (
        current === null ||
        current.workerId !== input.workerId ||
        current.status !== 'RESERVED' ||
        current.leaseExpiresAt <= new Date()
      ) {
        throw new WorkerFenceError('Stale worker cannot finalize reservation');
      }
      const latestAttempt = await tx.executionAttempt.findFirst({
        where: { logicalRunId: current.logicalRunId, stage: current.stage },
        orderBy: { attempt: 'desc' },
      });
      if (
        latestAttempt === null ||
        latestAttempt.workerId !== input.workerId ||
        latestAttempt.attempt !== current.attempt
      ) {
        throw new WorkerFenceError('Fencing token superseded');
      }
      if (
        input.actualMs >
        current.leaseExpiresAt.getTime() - current.createdAt.getTime()
      ) {
        throw new WorkerFenceError(
          'Actual active time exceeds reserved window',
        );
      }
      const delta =
        input.actualMs -
        (current.leaseExpiresAt.getTime() - current.createdAt.getTime());
      const updated = await tx.budgetReservation.update({
        where: { reservationId: input.reservationId },
        data: { status: 'FINALIZED', outcome: input.outcome },
      });
      await tx.executionWindow.updateMany({
        where: {
          logicalRunId: current.logicalRunId,
          stage: current.stage,
          attempt: current.attempt,
          seq: current.seq,
          workerId: input.workerId,
          status: 'OPEN',
        },
        data: { status: 'CLOSED', actualMs: input.actualMs },
      });
      if (delta !== 0) {
        await tx.budgetAccount.update({
          where: { logicalRunId: input.logicalRunId },
          data: { activeMsUsed: { increment: delta } },
        });
      }
      return toReservation(updated);
    };
    return client === undefined
      ? this.clientSource().$transaction(run)
      : run(asDbClient(client));
  }

  /// Increments the durable repair-round counter under the account row lock.
  async incrementRepairRound(
    input: RepairRoundRequest,
    client?: unknown,
  ): Promise<BudgetAccountRecord> {
    const run = async (tx: DbClient): Promise<BudgetAccountRecord> => {
      const locked = await this.lockAccount(tx, input.logicalRunId);
      if (locked === null) {
        throw new WorkerFenceError(
          `BudgetAccount missing: ${input.logicalRunId}`,
        );
      }
      const attempt = await tx.executionAttempt.findUnique({
        where: {
          logicalRunId_stage_attempt: {
            logicalRunId: input.logicalRunId,
            stage: input.stage,
            attempt: input.attempt,
          },
        },
      });
      if (attempt === null || attempt.workerId !== input.workerId) {
        throw new WorkerFenceError('Fencing token superseded');
      }
      const row = await tx.budgetAccount.update({
        where: { logicalRunId: input.logicalRunId },
        data: { repairRoundsUsed: { increment: 1 } },
      });
      return toAccount(row);
    };
    return client === undefined
      ? this.clientSource().$transaction(run)
      : run(asDbClient(client));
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
    const run = async (tx: DbClient): Promise<ExecutionAttemptRecord> => {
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

  /// Conservative lease recovery: charges the full reserved active window for
  /// orphan rows whose lease expired, closes their statuses, and marks the
  /// superseded attempt EXPIRED. A newer fencing token is never touched.
  async recoverExpiredLeases(
    input: ExpiredLeaseRecovery,
    client?: unknown,
  ): Promise<{
    reservations: BudgetReservationRecord[];
    windows: ExecutionWindowRecord[];
    attempts: ExecutionAttemptRecord[];
  }> {
    const run = async (tx: DbClient) => {
      const locked = await this.lockAccount(tx, input.logicalRunId);
      if (locked === null) {
        throw new WorkerFenceError(
          `BudgetAccount missing: ${input.logicalRunId}`,
        );
      }
      const reservations = await tx.budgetReservation.updateManyAndReturn({
        where: {
          logicalRunId: input.logicalRunId,
          status: 'RESERVED',
          leaseExpiresAt: { lte: input.now },
          workerId: input.workerId,
        },
        data: { status: 'EXPIRED', outcome: 'interrupted' },
      });
      const windows = await tx.executionWindow.updateManyAndReturn({
        where: {
          logicalRunId: input.logicalRunId,
          status: 'OPEN',
          leaseExpiresAt: { lte: input.now },
          workerId: input.workerId,
        },
        data: { status: 'EXPIRED' },
      });
      const attempts = await tx.executionAttempt.updateManyAndReturn({
        where: {
          logicalRunId: input.logicalRunId,
          status: 'STARTED',
          leaseExpiresAt: { lte: input.now },
          workerId: input.workerId,
          idempotencyScope: input.recoveryWorkerId,
        },
        data: { status: 'EXPIRED' },
      });
      // Full-window conservative charge; actualMs remains null because no
      // clean monotonic measurement exists for an orphaned operation.
      for (const window of windows) {
        await tx.budgetAccount.update({
          where: { logicalRunId: input.logicalRunId },
          data: { activeMsUsed: { increment: window.reservedMs } },
        });
      }
      return {
        reservations: reservations.map(toReservation),
        windows: windows.map(toWindow),
        attempts: attempts.map(toAttempt),
      };
    };
    return client === undefined
      ? this.clientSource().$transaction(run)
      : run(asDbClient(client));
  }
}
