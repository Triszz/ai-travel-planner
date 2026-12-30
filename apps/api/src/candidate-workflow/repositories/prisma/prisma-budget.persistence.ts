import { createHash } from 'node:crypto';

import type { PrismaClientSource } from '../../../places/repositories/prisma-client.js';
import {
  BUDGET_LIMITS,
  BudgetLimitError,
  FINGERPRINT_PATTERN,
  IdempotencyFingerprintConflictError,
  InvalidLedgerRequestError,
  LEDGER_LEASE,
  OPERATION_STATUSES,
  OPERATION_TYPES,
  RESOURCE_KINDS,
  WorkerFenceError,
  type BudgetAccountRecord,
  type BudgetReservationRecord,
  type BudgetSnapshot,
  type ExecutionAttemptRecord,
  type ExecutionWindowFinalization,
  type ExecutionWindowRecord,
  type ExecutionWindowRequest,
  type ExecutionWindowResult,
  type ExpiredLeaseRecovery,
  type IdempotencyOperationRecord,
  type LeaseRenewalRequest,
  type LeaseRenewalResult,
  type OperationClaimRequest,
  type OperationDispatchRequest,
  type OperationResult,
  type OperationSettlementRequest,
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
  toOperation,
  toReservation,
  toWindow,
  type DbClient,
} from './prisma-mappers.js';

const VALID_STAGES = ['COLLECTION', 'SCHEDULE'] as const;
const VALID_OUTCOMES = [
  'success',
  'failure',
  'timeout',
  'invalid-arguments',
  'interrupted',
  'cancelled',
] as const;

/// Universal lock order for ALL composed ledger transactions:
///   1. BudgetAccount (SELECT ... FOR UPDATE) -- serialization anchor, FIRST
///   2. ExecutionAttempt (unique key lookup)
///   3. IdempotencyOperation (unique key lookup)
///   4. BudgetReservation (by id / unique key)
///   5. ExecutionWindow (by reservationId / id / unique key)
///   6. IdempotencyRecord (isolated; acquired strictly last or outside ledger tx)
///
/// PostgreSQL NOW() is the sole authority for persisted lease creation,
/// renewal, expiry, recovery and takeover. Local monotonic time is never
/// written to persisted lease columns.
export class PrismaBudgetPersistenceRepository implements BudgetPersistenceRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

  /**
   * Monotonic `COLLECTION` attempt allocation for a claimed logical run.
   *
   * Runs under the universal `BudgetAccount` row lock and recovers expired
   * leases first. A live attempt owned by another worker refuses takeover so
   * concurrent retries cannot both acquire valid ownership; after expiry or
   * failure, the next retry receives `max(attempt) + 1` on the same account.
   */
  async nextCollectionAttempt(input: {
    logicalRunId: string;
    workerId: string;
    now?: Date;
  }): Promise<number> {
    return this.runLocked(input.logicalRunId, undefined, async (tx, now) => {
      await this.recoverExpiredLeasesInternal(tx, input.logicalRunId, now);
      const rows = await tx.executionAttempt.findMany({
        where: { logicalRunId: input.logicalRunId, stage: 'COLLECTION' },
        select: {
          attempt: true,
          workerId: true,
          status: true,
          leaseExpiresAt: true,
        },
      });
      const effectiveNow = input.now ?? now;
      const stillLive = rows.find(
        (row) => row.status === 'STARTED' && row.leaseExpiresAt > effectiveNow,
      );
      if (stillLive !== undefined && stillLive.workerId !== input.workerId) {
        throw new WorkerFenceError(
          'Cannot allocate a new attempt while a live worker owns the run',
        );
      }
      return rows.reduce((max, row) => Math.max(max, row.attempt), 0) + 1;
    });
  }

  private assertDomain(input: {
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
      throw new InvalidLedgerRequestError(
        'leaseExpiresAt must be a valid Date',
      );
    }
  }

  private assertFingerprint(
    fp: string | undefined,
    field = 'payloadFingerprint',
  ): void {
    if (fp === undefined || !FINGERPRINT_PATTERN.test(fp)) {
      throw new InvalidLedgerRequestError(
        `${field} must be a 64-character lowercase SHA-256 hex string`,
      );
    }
  }

  private assertOutcome(outcome: string): void {
    if (!VALID_OUTCOMES.includes(outcome as (typeof VALID_OUTCOMES)[number])) {
      throw new InvalidLedgerRequestError(`unknown outcome ${outcome}`);
    }
  }

  /// Transaction-timestamp authority (PostgreSQL NOW()/statement_time).
  private async dbNow(tx: DbClient): Promise<Date> {
    const rows = await tx.$queryRaw<
      Array<{ now: Date }>
    >`SELECT NOW() AS "now"`;
    return rows[0]!.now;
  }

  /// Atomic account creation under an exclusive row lock; no P2002 re-read race.
  async getOrCreateAccount(logicalRunId: string): Promise<BudgetAccountRecord> {
    return this.clientSource().$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "BudgetAccount" ("logicalRunId", "updatedAt")
        VALUES (${logicalRunId}, NOW() AT TIME ZONE 'UTC')
        ON CONFLICT ("logicalRunId") DO NOTHING
      `;
      const locked = await this.lockAccount(tx, logicalRunId);
      if (locked === null) {
        throw new WorkerFenceError(`BudgetAccount missing: ${logicalRunId}`);
      }
      return locked;
    });
  }

  /// Synchronous acquisition helper: BudgetAccount row lock is always first.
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

  private async runLocked<T>(
    logicalRunId: string,
    client: unknown,
    work: (tx: DbClient, now: Date, account: BudgetAccountRecord) => Promise<T>,
  ): Promise<T> {
    const body = async (tx: DbClient): Promise<T> => {
      const locked = await this.lockAccount(tx, logicalRunId);
      if (locked === null) {
        throw new WorkerFenceError(`BudgetAccount missing: ${logicalRunId}`);
      }
      const now = await this.dbNow(tx);
      return work(tx, now, locked);
    };
    return client === undefined
      ? this.clientSource().$transaction(body)
      : body(asDbClient(client));
  }

  async snapshot(
    logicalRunId: string,
    client?: unknown,
  ): Promise<BudgetSnapshot | null> {
    return this.runLocked(logicalRunId, client, async (tx, now) => {
      const account = await this.recoverExpiredLeasesInternal(
        tx,
        logicalRunId,
        now,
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
    }).catch((error: unknown) => {
      if (
        error instanceof WorkerFenceError &&
        error.message.startsWith('BudgetAccount missing')
      ) {
        return null;
      }
      throw error;
    });
  }

  async inTransaction<T>(work: (client: unknown) => Promise<T>): Promise<T> {
    return this.clientSource().$transaction((tx) => work(tx));
  }

  private async recoverExpiredLeasesInternal(
    tx: DbClient,
    logicalRunId: string,
    now: Date,
  ): Promise<BudgetAccountRecord> {
    // 2. ExecutionAttempt (lock order 2): expire only STARTED attempts that
    // have no live OPEN windows or RESERVED reservations remaining.
    const liveWindows = await tx.executionWindow.count({
      where: { logicalRunId, status: 'OPEN', leaseExpiresAt: { gt: now } },
    });
    const liveReservations = await tx.budgetReservation.count({
      where: { logicalRunId, status: 'RESERVED', leaseExpiresAt: { gt: now } },
    });
    if (liveWindows === 0 && liveReservations === 0) {
      await tx.executionAttempt.updateMany({
        where: {
          logicalRunId,
          status: 'STARTED',
          leaseExpiresAt: { lte: now },
        },
        data: { status: 'EXPIRED' },
      });
    }

    // 5. ExecutionWindow (lock order 5): expired OPEN charges full reservedMs.
    const windows = await tx.executionWindow.updateManyAndReturn({
      where: {
        logicalRunId,
        status: 'OPEN',
        leaseExpiresAt: { lte: now },
      },
      data: { status: 'EXPIRED' },
    });

    // 4. BudgetReservation (lock order 4): expired RESERVED charges 1 tool call.
    const expiredReservations = await tx.budgetReservation.updateManyAndReturn({
      where: {
        logicalRunId,
        status: 'RESERVED',
        leaseExpiresAt: { lte: now },
      },
      data: {
        status: 'FINALIZED',
        outcome: 'interrupted',
        leaseExpiresAt: now,
      },
    });

    // 3. IdempotencyOperation (lock order 3): uncertain/recovered operations.
    const expiredOps = await tx.idempotencyOperation.updateManyAndReturn({
      where: {
        logicalRunId,
        status: { in: ['CLAIMED', 'DISPATCH_AUTHORIZED', 'DISPATCH_STARTED'] },
        leaseExpiresAt: { lte: now },
      },
      data: {
        status: 'RECOVERED',
        settlementOutcome: 'interrupted',
        recoveredAt: now,
        updatedAt: now,
      },
    });
    const opIds = expiredOps.map((o) => o.operationId);
    if (opIds.length > 0) {
      await tx.executionWindow.updateMany({
        where: { logicalRunId, operationId: { in: opIds }, status: 'OPEN' },
        data: { status: 'EXPIRED' },
      });
      await tx.budgetReservation.updateMany({
        where: {
          logicalRunId,
          operationId: { in: opIds },
          status: 'RESERVED',
        },
        data: {
          status: 'FINALIZED',
          outcome: 'interrupted',
          leaseExpiresAt: now,
        },
      });
    }

    const reservationsCharged = expiredReservations.length;
    const charge = windows.reduce((sum, w) => sum + w.reservedMs, 0);
    if (reservationsCharged > 0 || charge > 0) {
      return toAccount(
        await tx.budgetAccount.update({
          where: { logicalRunId },
          data: {
            toolCallsUsed: { increment: reservationsCharged },
            ...(charge > 0 ? { activeMsUsed: { increment: charge } } : {}),
          },
        }),
      );
    }
    return (await this.lockAccount(tx, logicalRunId))!;
  }

  async recoverExpiredLeases(
    input: ExpiredLeaseRecovery,
    client?: unknown,
  ): Promise<BudgetAccountRecord> {
    // D3: persisted lease comparisons always use PostgreSQL NOW(); `input.now`
    // is retained for API compatibility but never used as the authority.
    return this.runLocked(input.logicalRunId, client, (tx, now) =>
      this.recoverExpiredLeasesInternal(tx, input.logicalRunId, now),
    );
  }

  private async activeAttempt(
    tx: DbClient,
    now: Date,
    logicalRunId: string,
    stage: string,
    attempt: number,
    workerId: string,
  ): Promise<ExecutionAttemptRecord> {
    const row = await tx.executionAttempt.findUnique({
      where: { logicalRunId_stage_attempt: { logicalRunId, stage, attempt } },
    });
    if (
      row === null ||
      row.workerId !== workerId ||
      row.status !== 'STARTED' ||
      row.leaseExpiresAt <= now
    ) {
      throw new WorkerFenceError(
        'Worker is not the current owner of an active execution attempt',
      );
    }
    return toAttempt(row);
  }

  private async activeOwnerAttempt(
    tx: DbClient,
    now: Date,
    logicalRunId: string,
    workerId: string,
  ): Promise<ExecutionAttemptRecord | null> {
    const row = await tx.executionAttempt.findFirst({
      where: {
        logicalRunId,
        workerId,
        status: 'STARTED',
        leaseExpiresAt: { gt: now },
      },
      orderBy: { attempt: 'desc' },
    });
    return row === null ? null : toAttempt(row);
  }

  async renewLeases(
    request: LeaseRenewalRequest,
    client?: unknown,
  ): Promise<LeaseRenewalResult> {
    if (!request.workerId) {
      throw new InvalidLedgerRequestError('workerId is required');
    }
    return this.runLocked(request.logicalRunId, client, async (tx, now) => {
      // Fail closed first: expired resources are recovered/consumed before
      // any renewal is permitted.
      await this.recoverExpiredLeasesInternal(tx, request.logicalRunId, now);
      const attempt =
        request.stage !== undefined && request.attempt !== undefined
          ? await this.activeAttempt(
              tx,
              now,
              request.logicalRunId,
              request.stage,
              request.attempt,
              request.workerId,
            )
          : await this.activeOwnerAttempt(
              tx,
              now,
              request.logicalRunId,
              request.workerId,
            );
      if (attempt === null) {
        throw new WorkerFenceError('No live execution attempt for worker');
      }
      // D2/D3: new lease = PostgreSQL NOW() + LEASE_MS, never Date.now().
      const leaseExpiresAt =
        request.leaseExpiresAt ??
        new Date(now.getTime() + LEDGER_LEASE.LEASE_MS);
      if (leaseExpiresAt <= now) {
        throw new InvalidLedgerRequestError('lease must be in the future');
      }
      // Update all applicable live resources atomically under the account lock.
      const renewedAttempt = await tx.executionAttempt.updateMany({
        where: {
          logicalRunId: request.logicalRunId,
          id: attempt.id,
          workerId: request.workerId,
          status: 'STARTED',
          leaseExpiresAt: { gt: now },
        },
        data: { leaseExpiresAt },
      });
      if (renewedAttempt.count !== 1) {
        throw new WorkerFenceError('Execution attempt lease was lost');
      }
      const renewedWindows = await tx.executionWindow.updateMany({
        where: {
          logicalRunId: request.logicalRunId,
          workerId: request.workerId,
          status: 'OPEN',
          leaseExpiresAt: { gt: now },
          ...(request.operationIds
            ? { operationId: { in: request.operationIds } }
            : {}),
        },
        data: { leaseExpiresAt },
      });
      const renewedReservations = await tx.budgetReservation.updateMany({
        where: {
          logicalRunId: request.logicalRunId,
          workerId: request.workerId,
          status: 'RESERVED',
          leaseExpiresAt: { gt: now },
          ...(request.operationIds
            ? { operationId: { in: request.operationIds } }
            : {}),
        },
        data: { leaseExpiresAt },
      });
      const renewedOperations = await tx.idempotencyOperation.updateMany({
        where: {
          logicalRunId: request.logicalRunId,
          status: {
            in: ['DISPATCH_AUTHORIZED', 'DISPATCH_STARTED', 'UNCERTAIN'],
          },
          leaseExpiresAt: { gt: now },
          ...(request.operationIds
            ? { operationId: { in: request.operationIds } }
            : {}),
        },
        data: { leaseExpiresAt, updatedAt: now },
      });
      const account = (await this.lockAccount(tx, request.logicalRunId))!;
      const updated = await tx.executionAttempt.findUnique({
        where: { id: attempt.id },
      });
      return {
        account,
        attempt: toAttempt(updated!),
        renewedWindows: renewedWindows.count,
        renewedReservations: renewedReservations.count,
        renewedOperations: renewedOperations.count,
      };
    });
  }

  private async claimOperationInternal(
    tx: DbClient,
    now: Date,
    request: OperationClaimRequest,
    expectedType: string,
    expectedKind: string,
  ): Promise<OperationResult> {
    this.assertFingerprint(request.payloadFingerprint);
    if (!request.operationId || !request.workerId) {
      throw new InvalidLedgerRequestError(
        'operationId and workerId are required',
      );
    }
    if (
      request.operationType !== undefined &&
      request.operationType !== expectedType
    ) {
      throw new InvalidLedgerRequestError('operationType mismatch');
    }
    await this.activeAttempt(
      tx,
      now,
      request.logicalRunId,
      request.stage ?? 'COLLECTION',
      request.attempt ?? 0,
      request.workerId,
    );
    const leaseExpiresAt = new Date(now.getTime() + LEDGER_LEASE.LEASE_MS);
    const existing = await tx.idempotencyOperation.findUnique({
      where: {
        logicalRunId_operationId: {
          logicalRunId: request.logicalRunId,
          operationId: request.operationId,
        },
      },
    });
    if (existing !== null) {
      if (existing.legacyRow) {
        throw new WorkerFenceError('Legacy operationId is never replayed');
      }
      if (
        existing.payloadFingerprint !== request.payloadFingerprint ||
        existing.operationType !== expectedType ||
        existing.resourceKind !== expectedKind
      ) {
        throw new IdempotencyFingerprintConflictError(request.operationId);
      }
      if (
        existing.status === OPERATION_STATUSES.UNCERTAIN ||
        existing.status === OPERATION_STATUSES.RECOVERED
      ) {
        throw new WorkerFenceError(
          'UNCERTAIN/RECOVERED operation cannot authorize dispatch',
        );
      }
      return {
        operation: toOperation(existing),
        account: (await this.lockAccount(tx, request.logicalRunId))!,
        replayed: true,
      };
    }
    // Create transient CLAIMED inside this transaction; immediately transition
    // to DISPATCH_AUTHORIZED before commit (no committed CLAIMED row is valid).
    await tx.idempotencyOperation.create({
      data: {
        logicalRunId: request.logicalRunId,
        operationId: request.operationId,
        operationType: expectedType,
        resourceKind: expectedKind,
        payloadFingerprint: request.payloadFingerprint,
        status: OPERATION_STATUSES.CLAIMED,
        leaseExpiresAt,
        legacyRow: false,
        updatedAt: now,
      },
    });
    const operation = toOperation(
      await tx.idempotencyOperation.update({
        where: {
          logicalRunId_operationId: {
            logicalRunId: request.logicalRunId,
            operationId: request.operationId,
          },
        },
        data: { status: OPERATION_STATUSES.DISPATCH_AUTHORIZED },
      }),
    );
    return {
      operation,
      account: (await this.lockAccount(tx, request.logicalRunId))!,
      replayed: false,
    };
  }

  async claimOperation(
    request: OperationClaimRequest,
    client?: unknown,
  ): Promise<OperationResult> {
    const kind =
      request.operationType === OPERATION_TYPES.MODEL_OPERATION
        ? RESOURCE_KINDS.MODEL
        : request.operationType === OPERATION_TYPES.TOOL_DISPATCH
          ? RESOURCE_KINDS.TOOL
          : RESOURCE_KINDS.REPAIR;
    return this.runLocked(request.logicalRunId, client, (tx, now) =>
      this.claimOperationInternal(
        tx,
        now,
        request,
        request.operationType,
        kind,
      ),
    );
  }

  async markDispatchStarted(
    request: OperationDispatchRequest,
    client?: unknown,
  ): Promise<OperationResult> {
    return this.runLocked(request.logicalRunId, client, async (tx, now) => {
      await this.recoverExpiredLeasesInternal(tx, request.logicalRunId, now);
      const existing = await tx.idempotencyOperation.findUnique({
        where: {
          logicalRunId_operationId: {
            logicalRunId: request.logicalRunId,
            operationId: request.operationId,
          },
        },
      });
      if (existing === null) {
        throw new WorkerFenceError('Operation does not exist');
      }
      if (existing.legacyRow) {
        throw new WorkerFenceError('Legacy operationId is never replayed');
      }
      if (
        request.payloadFingerprint !== undefined &&
        existing.payloadFingerprint !== request.payloadFingerprint
      ) {
        throw new IdempotencyFingerprintConflictError(request.operationId);
      }
      if (existing.status === OPERATION_STATUSES.SETTLED) {
        return {
          operation: toOperation(existing),
          account: (await this.lockAccount(tx, request.logicalRunId))!,
          replayed: true,
        };
      }
      if (
        existing.status !== OPERATION_STATUSES.DISPATCH_AUTHORIZED ||
        (existing.status as string) === OPERATION_STATUSES.UNCERTAIN ||
        (existing.status as string) === OPERATION_STATUSES.RECOVERED
      ) {
        throw new WorkerFenceError(
          'Operation is not authorized for dispatch start',
        );
      }
      const updated = await tx.idempotencyOperation.update({
        where: {
          logicalRunId_operationId: {
            logicalRunId: request.logicalRunId,
            operationId: request.operationId,
          },
        },
        data: { status: OPERATION_STATUSES.DISPATCH_STARTED, updatedAt: now },
      });
      return {
        operation: toOperation(updated),
        account: (await this.lockAccount(tx, request.logicalRunId))!,
        replayed: false,
      };
    });
  }

  async settleOperation(
    request: OperationSettlementRequest,
    client?: unknown,
  ): Promise<OperationResult> {
    this.assertOutcome(request.outcome);
    if (
      !Number.isInteger(request.actualMs) ||
      request.actualMs < 0 ||
      request.actualMs > BUDGET_LIMITS.MAX_ACTIVE_MS
    ) {
      throw new InvalidLedgerRequestError('actualMs out of range');
    }
    return this.runLocked(request.logicalRunId, client, async (tx, now) => {
      const existing = await tx.idempotencyOperation.findUnique({
        where: {
          logicalRunId_operationId: {
            logicalRunId: request.logicalRunId,
            operationId: request.operationId,
          },
        },
      });
      if (existing === null || existing.legacyRow) {
        throw new WorkerFenceError('Operation does not exist or is legacy');
      }
      if (existing.payloadFingerprint !== request.payloadFingerprint) {
        throw new IdempotencyFingerprintConflictError(request.operationId);
      }
      if (existing.status === OPERATION_STATUSES.SETTLED) {
        return {
          operation: toOperation(existing),
          account: (await this.lockAccount(tx, request.logicalRunId))!,
          replayed: true,
        };
      }
      if (
        existing.status === OPERATION_STATUSES.UNCERTAIN ||
        existing.status === OPERATION_STATUSES.RECOVERED
      ) {
        throw new WorkerFenceError(
          'Uncertain operation cannot be settled by replay',
        );
      }
      if (existing.leaseExpiresAt === null || existing.leaseExpiresAt <= now) {
        throw new WorkerFenceError('Operation lease expired');
      }
      const updated = await tx.idempotencyOperation.update({
        where: {
          logicalRunId_operationId: {
            logicalRunId: request.logicalRunId,
            operationId: request.operationId,
          },
        },
        data: {
          status: OPERATION_STATUSES.SETTLED,
          settlementOutcome: request.outcome,
          actualMs: request.actualMs,
          settledAt: now,
          updatedAt: now,
        },
      });
      return {
        operation: toOperation(updated),
        account: (await this.lockAccount(tx, request.logicalRunId))!,
        replayed: false,
      };
    });
  }

  private async headroom(
    tx: DbClient,
    account: BudgetAccountRecord,
    logicalRunId: string,
    reservedMs: number,
    extraToolCall: boolean,
  ): Promise<void> {
    const reservedCalls = await tx.budgetReservation.count({
      where: { logicalRunId, status: 'RESERVED' },
    });
    if (
      account.toolCallsUsed + reservedCalls + (extraToolCall ? 1 : 0) >
      BUDGET_LIMITS.MAX_TOOL_CALLS
    ) {
      throw new BudgetLimitError(
        'tool-calls',
        'Tool-call budget exhausted (12)',
      );
    }
    const openWindows = await tx.executionWindow.findMany({
      where: { logicalRunId, status: 'OPEN' },
      select: { reservedMs: true },
    });
    const heldMs = openWindows.reduce((sum, w) => sum + w.reservedMs, 0);
    if (
      account.activeMsUsed + heldMs + reservedMs >
      BUDGET_LIMITS.MAX_ACTIVE_MS
    ) {
      throw new BudgetLimitError(
        'active-ms',
        'Active execution budget exhausted (90000 ms)',
      );
    }
  }

  async reserveToolCall(
    request: ReservationRequest,
    client?: unknown,
  ): Promise<ReservationResult> {
    this.assertDomain(request);
    if (!request.workerId) {
      throw new InvalidLedgerRequestError('workerId is required');
    }
    const opId = request.operationId ?? `tool-${crypto.randomUUID()}`;
    const fp = request.payloadFingerprint ?? '0'.repeat(64);
    try {
      return await this.runLocked(
        request.logicalRunId,
        client,
        async (tx, now, locked) => {
          const account = await this.recoverExpiredLeasesInternal(
            tx,
            request.logicalRunId,
            now,
          );
          await this.activeAttempt(
            tx,
            now,
            request.logicalRunId,
            request.stage,
            request.attempt,
            request.workerId,
          );
          const claimed = await this.claimOperationInternal(
            tx,
            now,
            {
              logicalRunId: request.logicalRunId,
              operationId: opId,
              operationType: OPERATION_TYPES.TOOL_DISPATCH,
              payloadFingerprint: fp,
              workerId: request.workerId,
              stage: request.stage,
              attempt: request.attempt,
            },
            OPERATION_TYPES.TOOL_DISPATCH,
            RESOURCE_KINDS.TOOL,
          );
          if (claimed.replayed) {
            const reservation = await tx.budgetReservation.findFirst({
              where: { logicalRunId: request.logicalRunId, operationId: opId },
            });
            const window = await tx.executionWindow.findFirst({
              where: { logicalRunId: request.logicalRunId, operationId: opId },
            });
            if (reservation === null || window === null) {
              throw new WorkerFenceError(
                'Replayed tool operation has no resources',
              );
            }
            return {
              account: claimed.account,
              reservation: toReservation(reservation),
              window: toWindow(window),
              operation: claimed.operation,
            };
          }
          await this.headroom(
            tx,
            account,
            request.logicalRunId,
            request.reservedMs,
            true,
          );
          const seq = request.seq ?? locked.nextToolSeq;
          const windowSeq = request.windowSeq ?? locked.nextWindowSeq;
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
          const leaseExpiresAt =
            request.leaseExpiresAt ??
            new Date(now.getTime() + LEDGER_LEASE.LEASE_MS);
          if (leaseExpiresAt <= now) {
            throw new InvalidLedgerRequestError('lease must be in the future');
          }
          const reservation = await tx.budgetReservation.create({
            data: {
              logicalRunId: request.logicalRunId,
              stage: request.stage,
              attempt: request.attempt,
              seq,
              workerId: request.workerId,
              leaseExpiresAt,
              operationId: opId,
              legacyRow: false,
              resourceKind: RESOURCE_KINDS.TOOL,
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
              leaseExpiresAt,
              operationId: opId,
              reservationId: reservation.reservationId,
              legacyRow: false,
              resourceKind: RESOURCE_KINDS.TOOL,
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
            operation: claimed.operation,
          };
        },
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new WorkerFenceError('Duplicate logical reservation identity');
      }
      throw error;
    }
  }

  async finalizeReservation(
    input: ReservationFinalization,
    client?: unknown,
  ): Promise<BudgetReservationRecord> {
    this.assertOutcome(input.outcome);
    if (
      !Number.isInteger(input.actualMs) ||
      input.actualMs < 0 ||
      input.actualMs > BUDGET_LIMITS.MAX_ACTIVE_MS
    ) {
      throw new InvalidLedgerRequestError(
        'actualMs must be a non-negative integer',
      );
    }
    return this.runLocked(input.logicalRunId, client, async (tx, now) => {
      await this.recoverExpiredLeasesInternal(tx, input.logicalRunId, now);
      // 4. BudgetReservation first (lock order 4).
      const current = await tx.budgetReservation.findUnique({
        where: { reservationId: input.reservationId },
      });
      if (current === null || current.workerId !== input.workerId) {
        throw new WorkerFenceError(
          'Reservation worker does not match fencing token',
        );
      }
      await this.activeAttempt(
        tx,
        now,
        current.logicalRunId,
        current.stage,
        current.attempt,
        input.workerId,
      );
      if (current.status === 'FINALIZED') {
        const window = await tx.executionWindow.findFirst({
          where: { reservationId: current.reservationId },
        });
        if (
          current.outcome === input.outcome &&
          window !== null &&
          window.status === 'CLOSED' &&
          window.actualMs === input.actualMs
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
      // 5. ExecutionWindow linked by reservationId, NEVER by seq.
      const window = await tx.executionWindow.findUnique({
        where: { reservationId: current.reservationId },
      });
      if (
        window === null ||
        window.status !== 'OPEN' ||
        window.workerId !== input.workerId ||
        window.leaseExpiresAt <= now
      ) {
        throw new WorkerFenceError(
          'No live OPEN execution window for reservation',
        );
      }
      if (input.actualMs > window.reservedMs) {
        throw new InvalidLedgerRequestError(
          'actualMs exceeds reserved window; obtain another reservation',
        );
      }
      const updatedWindow = await tx.executionWindow.updateMany({
        where: {
          id: window.id,
          status: 'OPEN',
          workerId: input.workerId,
          reservationId: current.reservationId,
        },
        data: { status: 'CLOSED', actualMs: input.actualMs },
      });
      if (updatedWindow.count !== 1) {
        throw new WorkerFenceError('Execution window was concurrently settled');
      }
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
      await tx.budgetAccount.update({
        where: { logicalRunId: input.logicalRunId },
        data: {
          toolCallsUsed: { increment: 1 },
          ...(input.actualMs > 0
            ? { activeMsUsed: { increment: input.actualMs } }
            : {}),
        },
      });
      if (current.operationId !== null) {
        await tx.idempotencyOperation.updateMany({
          where: {
            logicalRunId: current.logicalRunId,
            operationId: current.operationId,
            status: {
              in: ['CLAIMED', 'DISPATCH_AUTHORIZED', 'DISPATCH_STARTED'],
            },
          },
          data: {
            status: OPERATION_STATUSES.SETTLED,
            settlementOutcome: input.outcome,
            actualMs: input.actualMs,
            settledAt: now,
            updatedAt: now,
          },
        });
      }
      return toReservation(
        (await tx.budgetReservation.findUnique({
          where: { reservationId: input.reservationId },
        }))!,
      );
    });
  }

  async reserveExecutionWindow(
    request: ExecutionWindowRequest,
    client?: unknown,
  ): Promise<ExecutionWindowResult> {
    this.assertDomain(request);
    this.assertFingerprint(request.payloadFingerprint);
    if (!request.workerId || !request.operationId) {
      throw new InvalidLedgerRequestError(
        'operationId and workerId are required',
      );
    }
    return this.runLocked(
      request.logicalRunId,
      client,
      async (tx, now, locked) => {
        const account = await this.recoverExpiredLeasesInternal(
          tx,
          request.logicalRunId,
          now,
        );
        await this.activeAttempt(
          tx,
          now,
          request.logicalRunId,
          request.stage,
          request.attempt,
          request.workerId,
        );
        const claimed = await this.claimOperationInternal(
          tx,
          now,
          {
            logicalRunId: request.logicalRunId,
            operationId: request.operationId,
            operationType: OPERATION_TYPES.MODEL_OPERATION,
            payloadFingerprint: request.payloadFingerprint,
            workerId: request.workerId,
            stage: request.stage,
            attempt: request.attempt,
          },
          OPERATION_TYPES.MODEL_OPERATION,
          RESOURCE_KINDS.MODEL,
        );
        if (claimed.replayed) {
          const window = await tx.executionWindow.findFirst({
            where: {
              logicalRunId: request.logicalRunId,
              operationId: request.operationId,
            },
          });
          if (window === null) {
            throw new WorkerFenceError(
              'Replayed model operation has no window',
            );
          }
          return {
            account: claimed.account,
            window: toWindow(window),
            operation: claimed.operation,
          };
        }
        // Model operations consume active time only, never a tool call.
        await this.headroom(
          tx,
          account,
          request.logicalRunId,
          request.reservedMs,
          false,
        );
        const leaseExpiresAt =
          request.leaseExpiresAt ??
          new Date(now.getTime() + LEDGER_LEASE.LEASE_MS);
        if (leaseExpiresAt <= now) {
          throw new InvalidLedgerRequestError('lease must be in the future');
        }
        const window = await tx.executionWindow.create({
          data: {
            logicalRunId: request.logicalRunId,
            stage: request.stage,
            attempt: request.attempt,
            seq: locked.nextWindowSeq,
            workerId: request.workerId,
            reservedMs: request.reservedMs,
            leaseExpiresAt,
            operationId: request.operationId,
            reservationId: null,
            legacyRow: false,
            resourceKind: RESOURCE_KINDS.MODEL,
          },
        });
        const updatedAccount = toAccount(
          await tx.budgetAccount.update({
            where: { logicalRunId: request.logicalRunId },
            data: { nextWindowSeq: locked.nextWindowSeq + 1 },
          }),
        );
        return {
          account: updatedAccount,
          window: toWindow(window),
          operation: claimed.operation,
        };
      },
    );
  }

  async finalizeExecutionWindow(
    input: ExecutionWindowFinalization,
    client?: unknown,
  ): Promise<ExecutionWindowRecord> {
    this.assertOutcome(input.outcome);
    if (
      !Number.isInteger(input.actualMs) ||
      input.actualMs < 0 ||
      input.actualMs > BUDGET_LIMITS.MAX_ACTIVE_MS
    ) {
      throw new InvalidLedgerRequestError('actualMs out of range');
    }
    return this.runLocked(input.logicalRunId, client, async (tx, now) => {
      await this.recoverExpiredLeasesInternal(tx, input.logicalRunId, now);
      const window = await tx.executionWindow.findUnique({
        where: { id: input.windowId },
      });
      if (
        window === null ||
        window.workerId !== input.workerId ||
        window.resourceKind !== RESOURCE_KINDS.MODEL
      ) {
        throw new WorkerFenceError(
          'Model window worker does not match fencing token',
        );
      }
      await this.activeAttempt(
        tx,
        now,
        window.logicalRunId,
        window.stage,
        window.attempt,
        input.workerId,
      );
      if (window.status === 'CLOSED') {
        if (window.actualMs === input.actualMs) return toWindow(window);
        throw new WorkerFenceError(
          'Conflicting finalization of a settled window',
        );
      }
      if (window.status !== 'OPEN' || window.leaseExpiresAt <= now) {
        throw new WorkerFenceError('No live OPEN model execution window');
      }
      if (input.actualMs > window.reservedMs) {
        throw new InvalidLedgerRequestError('actualMs exceeds reserved window');
      }
      await tx.executionWindow.updateMany({
        where: {
          id: window.id,
          status: 'OPEN',
          workerId: input.workerId,
          reservationId: null,
        },
        data: { status: 'CLOSED', actualMs: input.actualMs },
      });
      await tx.budgetAccount.update({
        where: { logicalRunId: input.logicalRunId },
        data: {
          ...(input.actualMs > 0
            ? { activeMsUsed: { increment: input.actualMs } }
            : {}),
        },
      });
      if (window.operationId !== null) {
        await tx.idempotencyOperation.updateMany({
          where: {
            logicalRunId: window.logicalRunId,
            operationId: window.operationId,
            status: {
              in: ['CLAIMED', 'DISPATCH_AUTHORIZED', 'DISPATCH_STARTED'],
            },
          },
          data: {
            status: OPERATION_STATUSES.SETTLED,
            settlementOutcome: input.outcome,
            actualMs: input.actualMs,
            settledAt: now,
            updatedAt: now,
          },
        });
      }
      return toWindow(
        (await tx.executionWindow.findUnique({ where: { id: window.id } }))!,
      );
    });
  }

  async incrementRepairRound(
    input: RepairRoundRequest,
    client?: unknown,
  ): Promise<RepairRoundResult> {
    if (input.operationId !== undefined && !input.operationId) {
      throw new InvalidLedgerRequestError('operationId must be non-empty');
    }
    const resolvedFp =
      input.payloadFingerprint ??
      createHash('sha256')
        .update(
          JSON.stringify([
            input.operationId,
            input.stage ?? null,
            input.attempt ?? null,
            input.workerId ?? null,
          ]),
        )
        .digest('hex');
    this.assertFingerprint(resolvedFp);
    const run = async (
      tx: DbClient,
      now: Date,
      _locked: BudgetAccountRecord,
    ): Promise<RepairRoundResult> => {
      const account = await this.recoverExpiredLeasesInternal(
        tx,
        input.logicalRunId,
        now,
      );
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
          if (existing.legacyRow) {
            throw new WorkerFenceError('Legacy operationId is never replayed');
          }
          if (existing.payloadFingerprint !== resolvedFp) {
            throw new IdempotencyFingerprintConflictError(input.operationId);
          }
          if (
            existing.status === OPERATION_STATUSES.UNCERTAIN ||
            existing.status === OPERATION_STATUSES.RECOVERED
          ) {
            return {
              status: 'uncertain-operation',
              account: toAccount(account),
              operation: toOperation(existing),
            };
          }
          return {
            status: 'duplicate',
            account: toAccount(account),
            operation: toOperation(existing),
          };
        }
      }
      if (
        input.stage !== undefined ||
        input.attempt !== undefined ||
        input.workerId !== undefined
      ) {
        assertStageAttempt(input);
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
          attempt.leaseExpiresAt <= now
        ) {
          return {
            status: 'invalid-ownership-or-state',
            account: toAccount(account),
          };
        }
      }
      if (account.repairRoundsUsed >= BUDGET_LIMITS.MAX_REPAIR_ROUNDS) {
        return { status: 'limit-reached', account: toAccount(account) };
      }
      const updated = await tx.budgetAccount.update({
        where: { logicalRunId: input.logicalRunId },
        data: { repairRoundsUsed: { increment: 1 } },
      });
      let operation: IdempotencyOperationRecord | undefined;
      if (input.operationId !== undefined) {
        operation = toOperation(
          await tx.idempotencyOperation.create({
            data: {
              logicalRunId: input.logicalRunId,
              operationId: input.operationId,
              operationType: OPERATION_TYPES.REPAIR_ROUND,
              resourceKind: RESOURCE_KINDS.REPAIR,
              payloadFingerprint: resolvedFp,
              status: OPERATION_STATUSES.SETTLED,
              settlementOutcome: 'success',
              leaseExpiresAt: null,
              settledAt: now,
              legacyRow: false,
              updatedAt: now,
            },
          }),
        );
      }
      return {
        status: 'accepted',
        account: toAccount(updated),
        operation,
      };
    };
    try {
      return await this.runLocked(input.logicalRunId, client, run);
    } catch (error) {
      if (isUniqueViolation(error) && input.operationId !== undefined) {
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
    this.assertDomain(input);
    try {
      return await this.runLocked(
        input.logicalRunId,
        client,
        async (tx, now) => {
          // Fail-closed takeover: no new attempt while live resources remain
          // for the same stage. A stage transition with an exhausted budget
          // is allowed so the workflow can observe the cumulative limits.
          const liveWindows = await tx.executionWindow.count({
            where: {
              logicalRunId: input.logicalRunId,
              stage: input.stage,
              status: 'OPEN',
              leaseExpiresAt: { gt: now },
            },
          });
          const liveReservations = await tx.budgetReservation.count({
            where: {
              logicalRunId: input.logicalRunId,
              stage: input.stage,
              status: 'RESERVED',
              leaseExpiresAt: { gt: now },
            },
          });
          if (liveWindows > 0 || liveReservations > 0) {
            throw new WorkerFenceError(
              'Cannot take over attempt while live ledger resources remain',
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
        },
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new WorkerFenceError('Duplicate execution attempt identity');
      }
      throw error;
    }
  }
}

function assertStageAttempt(input: { stage?: string; attempt?: number }): void {
  if (
    input.stage !== undefined &&
    !VALID_STAGES.includes(input.stage as (typeof VALID_STAGES)[number])
  ) {
    throw new InvalidLedgerRequestError(`unknown stage ${input.stage}`);
  }
  if (
    input.attempt !== undefined &&
    (!Number.isInteger(input.attempt) || input.attempt < 0)
  ) {
    throw new InvalidLedgerRequestError(
      'attempt must be a non-negative integer',
    );
  }
}
