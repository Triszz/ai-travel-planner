import { createHash } from 'node:crypto';

import {
  BUDGET_LIMITS,
  LEDGER_LEASE,
  OPERATION_STATUSES,
  OPERATION_TYPES,
  RESOURCE_KINDS,
  BudgetLimitError,
  IdempotencyFingerprintConflictError,
  InvalidLedgerRequestError,
  ShortlistVersionConflictError,
  WorkerFenceError,
  type BudgetAccountRecord,
  type BudgetReservationRecord,
  type BudgetSnapshot,
  type CandidateItemRecord,
  type CandidateItemUpdate,
  type CandidateShortlistRecord,
  type CandidateShortlistWithItems,
  type ExecutionAttemptRecord,
  type ExecutionWindowFinalization,
  type ExecutionWindowRecord,
  type ExecutionWindowRequest,
  type ExecutionWindowResult,
  type ExpiredLeaseRecovery,
  type IdempotencyCompletion,
  type IdempotencyOperationRecord,
  type IdempotencyRecord,
  type LeaseRenewalRequest,
  type LeaseRenewalResult,
  type NewCandidateItem,
  type NewCandidateShortlist,
  type NewIdempotencyRecord,
  type OperationClaimRequest,
  type OperationDispatchRequest,
  type OperationResult,
  type OperationSettlementRequest,
  type RepairRoundRequest,
  type RepairRoundResult,
  type ReservationFinalization,
  type ReservationRequest,
  type ReservationResult,
  type ShortlistConfirmation,
  type ShortlistStateUpdate,
} from '../../persistence.types.js';
import type {
  CandidateItemRepository,
  CandidateShortlistRepository,
} from '../repository.interfaces.js';
import type { BudgetPersistenceRepository } from '../budget-ledger.port.js';
import type { IdempotencyRepository } from '../idempotency.port.js';
import { idempotencyScope, sameJson } from '../prisma/prisma-mappers.js';

/// D4 ratified settlement outcomes (mirrors PrismaBudgetPersistenceRepository).
const VALID_OUTCOMES = [
  'success',
  'failure',
  'timeout',
  'invalid-arguments',
  'interrupted',
  'cancelled',
] as const;

function assertOutcome(outcome: string): void {
  if (!VALID_OUTCOMES.includes(outcome as (typeof VALID_OUTCOMES)[number])) {
    throw new InvalidLedgerRequestError(`unknown outcome ${outcome}`);
  }
}

/// In-memory states mirroring the unique constraints of the PostgreSQL schema.
/// Used by unit tests only; PostgreSQL concurrency is proven in integration tests.
export interface CandidateWorkflowMemoryStore {
  shortlists: Map<string, CandidateShortlistRecord>;
  items: Map<string, CandidateItemRecord>;
  accounts: Map<string, BudgetAccountRecord>;
  reservations: Map<string, BudgetReservationRecord>;
  windows: Map<string, ExecutionWindowRecord>;
  attempts: Map<string, ExecutionAttemptRecord>;
  idempotency: Map<string, IdempotencyRecord>;
  operations: Map<string, IdempotencyOperationRecord>;
}

export function createCandidateWorkflowMemoryStore(): CandidateWorkflowMemoryStore {
  return {
    shortlists: new Map(),
    items: new Map(),
    accounts: new Map(),
    reservations: new Map(),
    windows: new Map(),
    attempts: new Map(),
    idempotency: new Map(),
    operations: new Map(),
  };
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class InMemoryCandidateShortlistRepository implements CandidateShortlistRepository {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly store: CandidateWorkflowMemoryStore) {}

  /// Serializes work like the PostgreSQL row lock does. It does not roll back,
  /// so callers must validate before their first write.
  async inTransaction<T>(work: (client: unknown) => Promise<T>): Promise<T> {
    const result = this.tail.then(() => work(undefined));
    this.tail = result.catch(() => undefined);
    return result;
  }

  async create(
    input: NewCandidateShortlist,
  ): Promise<CandidateShortlistRecord> {
    if (
      [...this.store.shortlists.values()].some((s) => s.runId === input.runId)
    ) {
      throw new Error('Duplicate shortlist for PlanningRun');
    }
    const now = new Date();
    const row: CandidateShortlistRecord = {
      id: crypto.randomUUID(),
      runId: input.runId,
      ownerId: input.ownerId,
      groupId: input.groupId,
      status: input.status,
      stage: input.stage ?? null,
      attempt: 0,
      version: 1,
      confirmedAt: null,
      confirmedBy: null,
      expiresAt: input.expiresAt ?? null,
      planningInput: input.planningInput ?? null,
      schedulePlanId: null,
      createdAt: now,
      updatedAt: now,
    };
    this.store.shortlists.set(row.id, clone(row));
    return clone(row);
  }

  async findByRunId(runId: string): Promise<CandidateShortlistRecord | null> {
    const row = [...this.store.shortlists.values()].find(
      (s) => s.runId === runId,
    );
    return row ? clone(row) : null;
  }

  async findById(id: string): Promise<CandidateShortlistRecord | null> {
    const row = this.store.shortlists.get(id);
    return row ? clone(row) : null;
  }

  async loadWithItems(
    runId: string,
  ): Promise<CandidateShortlistWithItems | null> {
    const shortlist = await this.findByRunId(runId);
    if (shortlist === null) return null;
    const items = [...this.store.items.values()]
      .filter((i) => i.shortlistId === shortlist.id)
      .sort((a, b) => a.ordinal - b.ordinal)
      .map(clone);
    return { shortlist, items };
  }

  async lockByRunId(
    _client: unknown,
    runId: string,
  ): Promise<CandidateShortlistRecord | null> {
    return this.findByRunId(runId);
  }

  async updateState(
    input: ShortlistStateUpdate & { runId: string },
  ): Promise<CandidateShortlistRecord> {
    const row = await this.findByRunId(input.runId);
    if (row === null)
      throw new Error(`Shortlist does not exist: ${input.runId}`);
    if (row.version !== input.expectedVersion) {
      throw new ShortlistVersionConflictError(input.runId);
    }
    const updated: CandidateShortlistRecord = {
      ...row,
      status: input.status ?? row.status,
      stage: input.stage !== undefined ? input.stage : row.stage,
      attempt: input.attempt ?? row.attempt,
      expiresAt:
        input.expiresAt !== undefined ? input.expiresAt : row.expiresAt,
      schedulePlanId: input.schedulePlanId ?? row.schedulePlanId ?? null,
      version: row.version + 1,
      updatedAt: new Date(),
    };
    this.store.shortlists.set(updated.id, clone(updated));
    return clone(updated);
  }

  async recordConfirmation(
    input: ShortlistConfirmation & { runId: string },
  ): Promise<CandidateShortlistRecord> {
    const row = await this.findByRunId(input.runId);
    if (row === null)
      throw new Error(`Shortlist does not exist: ${input.runId}`);
    if (row.version !== input.expectedVersion) {
      throw new ShortlistVersionConflictError(input.runId);
    }
    if (row.ownerId !== input.confirmedBy) {
      throw new Error('Only the shortlist owner may confirm it');
    }
    const updated: CandidateShortlistRecord = {
      ...row,
      status: input.status,
      confirmedAt: input.confirmedAt,
      confirmedBy: input.confirmedBy,
      version: row.version + 1,
      updatedAt: new Date(),
    };
    this.store.shortlists.set(updated.id, clone(updated));
    return clone(updated);
  }
}

export class InMemoryCandidateItemRepository implements CandidateItemRepository {
  constructor(private readonly store: CandidateWorkflowMemoryStore) {}

  async createMany(items: NewCandidateItem[]): Promise<CandidateItemRecord[]> {
    for (const item of items) {
      const duplicate = [...this.store.items.values()].some(
        (existing) =>
          (existing.shortlistId === item.shortlistId &&
            existing.placeId === item.placeId) ||
          (existing.shortlistId === item.shortlistId &&
            existing.ordinal === item.ordinal) ||
          (item.candidateId !== undefined &&
            existing.candidateId === item.candidateId),
      );
      if (duplicate) {
        throw new Error('Duplicate candidate place, ordinal or candidate ID');
      }
    }
    const now = new Date();
    const created = items.map((item): CandidateItemRecord => ({
      candidateId: item.candidateId ?? crypto.randomUUID(),
      shortlistId: item.shortlistId,
      placeId: item.placeId,
      ordinal: item.ordinal,
      scores: clone(item.scores),
      reasoning: clone(item.reasoning),
      selection: item.selection ?? true,
      pinned: item.pinned ?? false,
      provenance: clone(item.provenance),
      createdAt: now,
      updatedAt: now,
    }));
    for (const row of created) {
      this.store.items.set(row.candidateId, clone(row));
    }
    return created.map(clone);
  }

  async findByCandidateId(
    candidateId: string,
  ): Promise<CandidateItemRecord | null> {
    const row = this.store.items.get(candidateId);
    return row ? clone(row) : null;
  }

  async updateSelectionAndPin(
    input: CandidateItemUpdate,
  ): Promise<CandidateItemRecord> {
    const row = this.store.items.get(input.candidateId);
    if (!row) throw new Error(`Candidate does not exist: ${input.candidateId}`);
    const shortlist = [...this.store.shortlists.values()].find(
      (s) => s.id === row.shortlistId,
    );
    if (!shortlist)
      throw new Error(`Shortlist does not exist: ${row.shortlistId}`);
    if (shortlist.version !== input.expectedVersion) {
      throw new ShortlistVersionConflictError(shortlist.runId);
    }
    const updated: CandidateItemRecord = {
      ...row,
      selection: input.selection ?? row.selection,
      pinned: input.pinned ?? row.pinned,
      updatedAt: new Date(),
    };
    this.store.items.set(updated.candidateId, clone(updated));
    shortlist.version += 1;
    shortlist.updatedAt = updated.updatedAt;
    return clone(updated);
  }
}

function assertDomain(input: {
  stage: string;
  attempt: number;
  reservedMs?: number;
}) {
  if (!['COLLECTION', 'SCHEDULE'].includes(input.stage)) {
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
    throw new InvalidLedgerRequestError('reservedMs out of range');
  }
}

export class InMemoryBudgetPersistenceRepository implements BudgetPersistenceRepository {
  constructor(private readonly store: CandidateWorkflowMemoryStore) {}

  async nextCollectionAttempt(input: {
    logicalRunId: string;
    workerId: string;
    now?: Date;
  }): Promise<number> {
    const now = input.now ?? new Date();
    await this.recoverExpiredLeases({ logicalRunId: input.logicalRunId, now });
    const rows = [...this.store.attempts.values()].filter(
      (row) =>
        row.logicalRunId === input.logicalRunId && row.stage === 'COLLECTION',
    );
    const live = rows.find(
      (row) => row.status === 'STARTED' && row.leaseExpiresAt > now,
    );
    if (live !== undefined && live.workerId !== input.workerId) {
      throw new WorkerFenceError(
        'Cannot allocate a new attempt while a live worker owns the run',
      );
    }
    return rows.reduce((max, row) => Math.max(max, row.attempt), 0) + 1;
  }

  async getOrCreateAccount(logicalRunId: string): Promise<BudgetAccountRecord> {
    if (!this.store.accounts.has(logicalRunId)) {
      const now = new Date();
      this.store.accounts.set(logicalRunId, {
        logicalRunId,
        toolCallsUsed: 0,
        repairRoundsUsed: 0,
        activeMsUsed: 0,
        nextToolSeq: 1,
        nextWindowSeq: 1,
        status: 'ACTIVE',
        createdAt: now,
        updatedAt: now,
      });
    }
    return clone(this.store.accounts.get(logicalRunId)!);
  }

  async lockAccount(
    _client: unknown,
    logicalRunId: string,
  ): Promise<BudgetAccountRecord | null> {
    const row = this.store.accounts.get(logicalRunId);
    return row ? clone(row) : null;
  }

  async inTransaction<T>(work: (client: unknown) => Promise<T>): Promise<T> {
    return work(this.store);
  }

  async recoverExpiredLeases(
    input: ExpiredLeaseRecovery,
  ): Promise<BudgetAccountRecord> {
    const now = input.now > new Date() ? input.now : new Date();
    let charge = 0;
    let toolCalls = 0;
    const liveWindows = [...this.store.windows.values()].some(
      (w) =>
        w.logicalRunId === input.logicalRunId &&
        w.status === 'OPEN' &&
        w.leaseExpiresAt > now,
    );
    const liveReservations = [...this.store.reservations.values()].some(
      (r) =>
        r.logicalRunId === input.logicalRunId &&
        r.status === 'RESERVED' &&
        r.leaseExpiresAt > now,
    );
    if (!liveWindows && !liveReservations) {
      for (const a of this.store.attempts.values()) {
        if (
          a.logicalRunId === input.logicalRunId &&
          a.status === 'STARTED' &&
          a.leaseExpiresAt <= now
        ) {
          a.status = 'EXPIRED';
        }
      }
    }
    const windowCharge = new Set<string>();
    for (const w of this.store.windows.values()) {
      if (
        w.logicalRunId === input.logicalRunId &&
        w.status === 'OPEN' &&
        w.leaseExpiresAt <= now
      ) {
        w.status = 'EXPIRED';
        if (!windowCharge.has(w.id)) {
          charge += w.reservedMs;
          windowCharge.add(w.id);
        }
      }
    }
    const expiredOpIds = new Set<string>();
    for (const r of this.store.reservations.values()) {
      if (
        r.logicalRunId === input.logicalRunId &&
        r.status === 'RESERVED' &&
        r.leaseExpiresAt <= now
      ) {
        r.status = 'FINALIZED';
        r.outcome = 'interrupted';
        r.leaseExpiresAt = now;
        toolCalls += 1;
        if (r.operationId != null) {
          expiredOpIds.add(r.operationId);
          const linkedWindow = [...this.store.windows.values()].find(
            (w) => w.reservationId === r.reservationId,
          );
          if (linkedWindow && linkedWindow.status === 'OPEN') {
            charge += linkedWindow.reservedMs;
          }
        }
      }
    }
    for (const op of this.store.operations.values()) {
      if (
        op.logicalRunId === input.logicalRunId &&
        ['CLAIMED', 'DISPATCH_AUTHORIZED', 'DISPATCH_STARTED'].includes(
          op.status,
        ) &&
        op.leaseExpiresAt !== null &&
        op.leaseExpiresAt <= now
      ) {
        op.status = 'RECOVERED';
        op.settlementOutcome = 'interrupted';
        op.recoveredAt = now;
        op.updatedAt = now;
        expiredOpIds.add(op.operationId);
      }
    }
    if (expiredOpIds.size > 0) {
      for (const w of this.store.windows.values()) {
        if (
          w.logicalRunId === input.logicalRunId &&
          w.operationId != null &&
          expiredOpIds.has(w.operationId) &&
          w.status === 'OPEN'
        ) {
          w.status = 'EXPIRED';
          if (!windowCharge.has(w.id)) {
            charge += w.reservedMs;
            windowCharge.add(w.id);
          }
        }
      }
      for (const r of this.store.reservations.values()) {
        if (
          r.logicalRunId === input.logicalRunId &&
          r.operationId != null &&
          expiredOpIds.has(r.operationId) &&
          r.status === 'RESERVED'
        ) {
          r.status = 'FINALIZED';
          r.outcome = 'interrupted';
          r.leaseExpiresAt = now;
          toolCalls += 1;
        }
      }
    }
    return this.commitRecovery(input.logicalRunId, charge, toolCalls, now);
  }

  private commitRecovery(
    logicalRunId: string,
    charge: number,
    toolCalls: number,
    now: Date,
  ): BudgetAccountRecord {
    let account = this.store.accounts.get(logicalRunId);
    if (!account) {
      account = {
        logicalRunId,
        toolCallsUsed: 0,
        repairRoundsUsed: 0,
        activeMsUsed: 0,
        nextToolSeq: 1,
        nextWindowSeq: 1,
        status: 'ACTIVE',
        createdAt: now,
        updatedAt: now,
      };
    }
    if (charge > 0 || toolCalls > 0) {
      account.activeMsUsed += charge;
      account.toolCallsUsed += toolCalls;
      account.updatedAt = now;
      this.store.accounts.set(logicalRunId, clone(account));
    }
    return clone(account);
  }

  async snapshot(logicalRunId: string): Promise<BudgetSnapshot | null> {
    if (!this.store.accounts.has(logicalRunId)) return null;
    const account = await this.recoverExpiredLeases({
      logicalRunId,
      now: new Date(),
    });
    const reservedToolCalls = [...this.store.reservations.values()].filter(
      (r) => r.logicalRunId === logicalRunId && r.status === 'RESERVED',
    ).length;
    const reservedActiveMs = [...this.store.windows.values()]
      .filter((w) => w.logicalRunId === logicalRunId && w.status === 'OPEN')
      .reduce((sum, w) => sum + w.reservedMs, 0);
    return {
      account,
      reservedToolCalls,
      reservedActiveMs,
      remainingToolCalls: Math.max(
        0,
        BUDGET_LIMITS.MAX_TOOL_CALLS -
          account.toolCallsUsed -
          reservedToolCalls,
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
  }

  private assertFingerprint(
    fp: string | undefined,
    field = 'payloadFingerprint',
  ): void {
    if (fp === undefined || !/^[0-9a-f]{64}$/.test(fp)) {
      throw new InvalidLedgerRequestError(
        `${field} must be a 64-character lowercase SHA-256 hex string`,
      );
    }
  }

  private activeAttempt(
    logicalRunId: string,
    now: Date,
    stage: string,
    attempt: number,
    workerId: string,
  ): ExecutionAttemptRecord {
    const row = [...this.store.attempts.values()].find(
      (a) =>
        a.logicalRunId === logicalRunId &&
        a.stage === stage &&
        a.attempt === attempt,
    );
    if (
      !row ||
      row.workerId !== workerId ||
      row.status !== 'STARTED' ||
      row.leaseExpiresAt <= now
    ) {
      throw new WorkerFenceError(
        'Worker is not the current owner of an active execution attempt',
      );
    }
    return row;
  }

  private headroom(
    account: BudgetAccountRecord,
    logicalRunId: string,
    reservedMs: number,
    extraToolCall: boolean,
  ): void {
    const reservedCalls = [...this.store.reservations.values()].filter(
      (r) => r.logicalRunId === logicalRunId && r.status === 'RESERVED',
    ).length;
    if (
      account.toolCallsUsed + reservedCalls + (extraToolCall ? 1 : 0) >
      BUDGET_LIMITS.MAX_TOOL_CALLS
    ) {
      throw new BudgetLimitError(
        'tool-calls',
        'Tool-call budget exhausted (12)',
      );
    }
    const heldMs = [...this.store.windows.values()]
      .filter((w) => w.logicalRunId === logicalRunId && w.status === 'OPEN')
      .reduce((sum, w) => sum + w.reservedMs, 0);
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

  private claimOperationInternal(
    now: Date,
    request: OperationClaimRequest,
    expectedType: string,
    expectedKind: string,
  ): { operation: IdempotencyOperationRecord; replayed: boolean } {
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
    this.activeAttempt(
      request.logicalRunId,
      now,
      request.stage ?? 'COLLECTION',
      request.attempt ?? 0,
      request.workerId,
    );
    const key = `${request.logicalRunId}:${request.operationId}`;
    const existing = this.store.operations.get(key);
    if (existing) {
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
      return { operation: clone(existing), replayed: true };
    }
    const leaseExpiresAt = new Date(now.getTime() + LEDGER_LEASE.LEASE_MS);
    const operation: IdempotencyOperationRecord = {
      logicalRunId: request.logicalRunId,
      operationId: request.operationId,
      operationType: expectedType,
      resourceKind: expectedKind,
      payloadFingerprint: request.payloadFingerprint,
      status: OPERATION_STATUSES.DISPATCH_AUTHORIZED,
      leaseExpiresAt,
      settlementOutcome: null,
      actualMs: null,
      settledAt: null,
      recoveredAt: null,
      legacyRow: false,
      createdAt: now,
      updatedAt: now,
    };
    this.store.operations.set(key, clone(operation));
    return { operation: clone(operation), replayed: false };
  }

  async renewLeases(request: LeaseRenewalRequest): Promise<LeaseRenewalResult> {
    if (!request.workerId) {
      throw new InvalidLedgerRequestError('workerId is required');
    }
    const now = new Date();
    await this.recoverExpiredLeases({
      logicalRunId: request.logicalRunId,
      now,
    });
    const attempt =
      request.stage !== undefined && request.attempt !== undefined
        ? this.activeAttempt(
            request.logicalRunId,
            now,
            request.stage,
            request.attempt,
            request.workerId,
          )
        : [...this.store.attempts.values()]
            .filter(
              (a) =>
                a.logicalRunId === request.logicalRunId &&
                a.workerId === request.workerId &&
                a.status === 'STARTED' &&
                a.leaseExpiresAt > now,
            )
            .sort((a, b) => b.attempt - a.attempt)[0];
    if (!attempt) {
      throw new WorkerFenceError('No live execution attempt for worker');
    }
    const leaseExpiresAt =
      request.leaseExpiresAt ?? new Date(now.getTime() + LEDGER_LEASE.LEASE_MS);
    if (leaseExpiresAt <= now) {
      throw new InvalidLedgerRequestError('lease must be in the future');
    }
    attempt.leaseExpiresAt = leaseExpiresAt;
    let renewedWindows = 0;
    for (const w of this.store.windows.values()) {
      if (
        w.logicalRunId === request.logicalRunId &&
        w.workerId === request.workerId &&
        w.status === 'OPEN' &&
        w.leaseExpiresAt > now &&
        (!request.operationIds ||
          (w.operationId != null &&
            request.operationIds.includes(w.operationId)))
      ) {
        w.leaseExpiresAt = leaseExpiresAt;
        renewedWindows += 1;
      }
    }
    let renewedReservations = 0;
    for (const r of this.store.reservations.values()) {
      if (
        r.logicalRunId === request.logicalRunId &&
        r.workerId === request.workerId &&
        r.status === 'RESERVED' &&
        r.leaseExpiresAt > now &&
        (!request.operationIds ||
          (r.operationId != null &&
            request.operationIds.includes(r.operationId)))
      ) {
        r.leaseExpiresAt = leaseExpiresAt;
        renewedReservations += 1;
      }
    }
    let renewedOperations = 0;
    for (const op of this.store.operations.values()) {
      if (
        op.logicalRunId === request.logicalRunId &&
        ['DISPATCH_AUTHORIZED', 'DISPATCH_STARTED', 'UNCERTAIN'].includes(
          op.status,
        ) &&
        op.leaseExpiresAt !== null &&
        op.leaseExpiresAt > now &&
        (!request.operationIds || request.operationIds.includes(op.operationId))
      ) {
        op.leaseExpiresAt = leaseExpiresAt;
        op.updatedAt = now;
        renewedOperations += 1;
      }
    }
    return {
      account: clone(this.store.accounts.get(request.logicalRunId)!),
      attempt: clone(attempt),
      renewedWindows,
      renewedReservations,
      renewedOperations,
    };
  }

  async claimOperation(
    request: OperationClaimRequest,
  ): Promise<OperationResult> {
    const now = new Date();
    await this.recoverExpiredLeases({
      logicalRunId: request.logicalRunId,
      now,
    });
    const kind =
      request.operationType === OPERATION_TYPES.MODEL_OPERATION
        ? RESOURCE_KINDS.MODEL
        : request.operationType === OPERATION_TYPES.TOOL_DISPATCH
          ? RESOURCE_KINDS.TOOL
          : RESOURCE_KINDS.REPAIR;
    const claimed = this.claimOperationInternal(
      now,
      request,
      request.operationType,
      kind,
    );
    return {
      operation: claimed.operation,
      account: clone(this.store.accounts.get(request.logicalRunId)!),
      replayed: claimed.replayed,
    };
  }

  async markDispatchStarted(
    request: OperationDispatchRequest,
  ): Promise<OperationResult> {
    const now = new Date();
    await this.recoverExpiredLeases({
      logicalRunId: request.logicalRunId,
      now,
    });
    const key = `${request.logicalRunId}:${request.operationId}`;
    const existing = this.store.operations.get(key);
    if (!existing || existing.legacyRow) {
      throw new WorkerFenceError('Operation does not exist or is legacy');
    }
    if (
      request.payloadFingerprint !== undefined &&
      existing.payloadFingerprint !== request.payloadFingerprint
    ) {
      throw new IdempotencyFingerprintConflictError(request.operationId);
    }
    if (existing.status === OPERATION_STATUSES.SETTLED) {
      return {
        operation: clone(existing),
        account: clone(this.store.accounts.get(request.logicalRunId)!),
        replayed: true,
      };
    }
    if (existing.status !== OPERATION_STATUSES.DISPATCH_AUTHORIZED) {
      throw new WorkerFenceError(
        'Operation is not authorized for dispatch start',
      );
    }
    existing.status = OPERATION_STATUSES.DISPATCH_STARTED;
    existing.updatedAt = now;
    return {
      operation: clone(existing),
      account: clone(this.store.accounts.get(request.logicalRunId)!),
      replayed: false,
    };
  }

  async settleOperation(
    request: OperationSettlementRequest,
  ): Promise<OperationResult> {
    assertOutcome(request.outcome);
    if (
      !Number.isInteger(request.actualMs) ||
      request.actualMs < 0 ||
      request.actualMs > BUDGET_LIMITS.MAX_ACTIVE_MS
    ) {
      throw new InvalidLedgerRequestError('actualMs out of range');
    }
    const now = new Date();
    await this.recoverExpiredLeases({
      logicalRunId: request.logicalRunId,
      now,
    });
    const key = `${request.logicalRunId}:${request.operationId}`;
    const existing = this.store.operations.get(key);
    if (!existing || existing.legacyRow) {
      throw new WorkerFenceError('Operation does not exist or is legacy');
    }
    if (existing.payloadFingerprint !== request.payloadFingerprint) {
      throw new IdempotencyFingerprintConflictError(request.operationId);
    }
    if (existing.status === OPERATION_STATUSES.SETTLED) {
      return {
        operation: clone(existing),
        account: clone(this.store.accounts.get(request.logicalRunId)!),
        replayed: true,
      };
    }
    if (
      existing.status === OPERATION_STATUSES.UNCERTAIN ||
      existing.status === OPERATION_STATUSES.RECOVERED ||
      existing.leaseExpiresAt === null ||
      existing.leaseExpiresAt <= now
    ) {
      throw new WorkerFenceError('Operation lease expired or uncertain');
    }
    existing.status = OPERATION_STATUSES.SETTLED;
    existing.settlementOutcome = request.outcome;
    existing.actualMs = request.actualMs;
    existing.settledAt = now;
    existing.updatedAt = now;
    return {
      operation: clone(existing),
      account: clone(this.store.accounts.get(request.logicalRunId)!),
      replayed: false,
    };
  }

  async reserveToolCall(
    request: ReservationRequest,
  ): Promise<ReservationResult> {
    assertDomain(request);
    if (request.seq !== undefined && request.seq < 1)
      throw new InvalidLedgerRequestError('seq must be positive');
    const now = new Date();
    const account = await this.recoverExpiredLeases({
      logicalRunId: request.logicalRunId,
      now,
    });
    this.activeAttempt(
      request.logicalRunId,
      now,
      request.stage,
      request.attempt,
      request.workerId,
    );
    const opId = request.operationId ?? `tool-${crypto.randomUUID()}`;
    const fp =
      request.payloadFingerprint ??
      createHash('sha256')
        .update(
          JSON.stringify([
            opId,
            request.stage,
            request.attempt,
            request.workerId,
          ]),
        )
        .digest('hex');
    const claimed = this.claimOperationInternal(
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
      const reservation = [...this.store.reservations.values()].find(
        (r) =>
          r.logicalRunId === request.logicalRunId && r.operationId === opId,
      );
      const window = [...this.store.windows.values()].find(
        (w) =>
          w.logicalRunId === request.logicalRunId && w.operationId === opId,
      );
      if (!reservation || !window) {
        throw new WorkerFenceError('Replayed tool operation has no resources');
      }
      return {
        account: clone(account),
        reservation: clone(reservation),
        window: clone(window),
        operation: claimed.operation,
      };
    }
    this.headroom(account, request.logicalRunId, request.reservedMs, true);
    const seq = request.seq ?? account.nextToolSeq;
    const windowSeq = request.windowSeq ?? account.nextWindowSeq;
    if (
      [...this.store.reservations.values()].some(
        (r) =>
          r.logicalRunId === request.logicalRunId &&
          r.stage === request.stage &&
          r.attempt === request.attempt &&
          r.seq === seq,
      )
    ) {
      throw new WorkerFenceError('Duplicate logical reservation identity');
    }
    const leaseExpiresAt =
      request.leaseExpiresAt ?? new Date(now.getTime() + LEDGER_LEASE.LEASE_MS);
    if (leaseExpiresAt <= now)
      throw new InvalidLedgerRequestError('lease must be in the future');
    const reservation: BudgetReservationRecord = {
      reservationId: crypto.randomUUID(),
      logicalRunId: request.logicalRunId,
      stage: request.stage,
      attempt: request.attempt,
      seq,
      workerId: request.workerId,
      status: 'RESERVED',
      outcome: null,
      leaseExpiresAt,
      createdAt: now,
      updatedAt: now,
      operationId: opId,
      legacyRow: false,
      resourceKind: RESOURCE_KINDS.TOOL,
    };
    const window: ExecutionWindowRecord = {
      id: crypto.randomUUID(),
      logicalRunId: request.logicalRunId,
      stage: request.stage,
      attempt: request.attempt,
      seq: windowSeq,
      workerId: request.workerId,
      reservedMs: request.reservedMs,
      actualMs: null,
      status: 'OPEN',
      leaseExpiresAt,
      createdAt: now,
      updatedAt: now,
      operationId: opId,
      reservationId: reservation.reservationId,
      legacyRow: false,
      resourceKind: RESOURCE_KINDS.TOOL,
    };
    const updatedAccount: BudgetAccountRecord = {
      ...account,
      nextToolSeq: account.nextToolSeq + 1,
      nextWindowSeq: account.nextWindowSeq + 1,
      updatedAt: now,
    };
    this.store.accounts.set(updatedAccount.logicalRunId, clone(updatedAccount));
    this.store.reservations.set(reservation.reservationId, clone(reservation));
    this.store.windows.set(window.id, clone(window));
    return {
      account: clone(updatedAccount),
      reservation: clone(reservation),
      window: clone(window),
      operation: claimed.operation,
    };
  }

  async finalizeReservation(
    input: ReservationFinalization,
  ): Promise<BudgetReservationRecord> {
    assertOutcome(input.outcome);
    const now = new Date();
    await this.recoverExpiredLeases({
      logicalRunId: input.logicalRunId,
      now,
    });
    const reservation = this.store.reservations.get(input.reservationId);
    if (!reservation || reservation.workerId !== input.workerId) {
      throw new WorkerFenceError(
        'Reservation worker does not match fencing token',
      );
    }
    this.activeAttempt(
      reservation.logicalRunId,
      now,
      reservation.stage,
      reservation.attempt,
      input.workerId,
    );
    const window = [...this.store.windows.values()].find(
      (w) =>
        w.reservationId === reservation.reservationId &&
        w.workerId === input.workerId,
    );
    if (reservation.status === 'FINALIZED') {
      if (
        reservation.outcome === input.outcome &&
        window !== undefined &&
        window.status === 'CLOSED' &&
        window.actualMs === input.actualMs
      ) {
        return clone(reservation);
      }
      throw new WorkerFenceError(
        'Conflicting finalization of a settled reservation',
      );
    }
    if (
      reservation.status !== 'RESERVED' ||
      !window ||
      window.status !== 'OPEN' ||
      window.leaseExpiresAt <= now
    ) {
      throw new WorkerFenceError('Reservation or window is no longer open');
    }
    if (input.actualMs > window.reservedMs) {
      throw new InvalidLedgerRequestError(
        'actualMs exceeds reserved window; obtain another reservation',
      );
    }
    reservation.status = 'FINALIZED';
    reservation.outcome = input.outcome;
    reservation.updatedAt = now;
    window.status = 'CLOSED';
    window.actualMs = input.actualMs;
    window.updatedAt = now;
    const account = this.store.accounts.get(input.logicalRunId)!;
    account.toolCallsUsed += 1;
    account.activeMsUsed += input.actualMs;
    account.updatedAt = now;
    if (reservation.operationId != null) {
      const op = this.store.operations.get(
        `${reservation.logicalRunId}:${reservation.operationId}`,
      );
      if (
        op &&
        ['CLAIMED', 'DISPATCH_AUTHORIZED', 'DISPATCH_STARTED'].includes(
          op.status,
        )
      ) {
        op.status = OPERATION_STATUSES.SETTLED;
        op.settlementOutcome = input.outcome;
        op.actualMs = input.actualMs;
        op.settledAt = now;
        op.updatedAt = now;
      }
    }
    return clone(reservation);
  }

  async reserveExecutionWindow(
    request: ExecutionWindowRequest,
  ): Promise<ExecutionWindowResult> {
    assertDomain(request);
    this.assertFingerprint(request.payloadFingerprint);
    const now = new Date();
    const account = await this.recoverExpiredLeases({
      logicalRunId: request.logicalRunId,
      now,
    });
    this.activeAttempt(
      request.logicalRunId,
      now,
      request.stage,
      request.attempt,
      request.workerId,
    );
    const claimed = this.claimOperationInternal(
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
      const window = [...this.store.windows.values()].find(
        (w) =>
          w.logicalRunId === request.logicalRunId &&
          w.operationId === request.operationId,
      );
      if (!window)
        throw new WorkerFenceError('Replayed model operation has no window');
      return {
        account: clone(account),
        window: clone(window),
        operation: claimed.operation,
      };
    }
    this.headroom(account, request.logicalRunId, request.reservedMs, false);
    const leaseExpiresAt =
      request.leaseExpiresAt ?? new Date(now.getTime() + LEDGER_LEASE.LEASE_MS);
    if (leaseExpiresAt <= now)
      throw new InvalidLedgerRequestError('lease must be in the future');
    const window: ExecutionWindowRecord = {
      id: crypto.randomUUID(),
      logicalRunId: request.logicalRunId,
      stage: request.stage,
      attempt: request.attempt,
      seq: account.nextWindowSeq,
      workerId: request.workerId,
      reservedMs: request.reservedMs,
      actualMs: null,
      status: 'OPEN',
      leaseExpiresAt,
      createdAt: now,
      updatedAt: now,
      operationId: request.operationId,
      reservationId: null,
      legacyRow: false,
      resourceKind: RESOURCE_KINDS.MODEL,
    };
    const updatedAccount: BudgetAccountRecord = {
      ...account,
      nextWindowSeq: account.nextWindowSeq + 1,
      updatedAt: now,
    };
    this.store.accounts.set(updatedAccount.logicalRunId, clone(updatedAccount));
    this.store.windows.set(window.id, clone(window));
    return {
      account: clone(updatedAccount),
      window: clone(window),
      operation: claimed.operation,
    };
  }

  async finalizeExecutionWindow(
    input: ExecutionWindowFinalization,
  ): Promise<ExecutionWindowRecord> {
    assertOutcome(input.outcome);
    const now = new Date();
    await this.recoverExpiredLeases({ logicalRunId: input.logicalRunId, now });
    const window = this.store.windows.get(input.windowId);
    if (
      !window ||
      window.workerId !== input.workerId ||
      window.resourceKind !== RESOURCE_KINDS.MODEL
    ) {
      throw new WorkerFenceError(
        'Model window worker does not match fencing token',
      );
    }
    this.activeAttempt(
      window.logicalRunId,
      now,
      window.stage,
      window.attempt,
      input.workerId,
    );
    if (window.status === 'CLOSED') {
      if (window.actualMs === input.actualMs) return clone(window);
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
    window.status = 'CLOSED';
    window.actualMs = input.actualMs;
    window.updatedAt = now;
    const account = this.store.accounts.get(input.logicalRunId)!;
    account.activeMsUsed += input.actualMs;
    account.updatedAt = now;
    if (window.operationId != null) {
      const op = this.store.operations.get(
        `${window.logicalRunId}:${window.operationId}`,
      );
      if (
        op &&
        ['CLAIMED', 'DISPATCH_AUTHORIZED', 'DISPATCH_STARTED'].includes(
          op.status,
        )
      ) {
        op.status = OPERATION_STATUSES.SETTLED;
        op.settlementOutcome = input.outcome;
        op.actualMs = input.actualMs;
        op.settledAt = now;
        op.updatedAt = now;
      }
    }
    return clone(window);
  }

  async incrementRepairRound(
    input: RepairRoundRequest,
  ): Promise<RepairRoundResult> {
    const now = new Date();
    const account = await this.recoverExpiredLeases({
      logicalRunId: input.logicalRunId,
      now,
    });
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
    if (input.operationId !== undefined) {
      const key = `${input.logicalRunId}:${input.operationId}`;
      const existing = this.store.operations.get(key);
      if (existing) {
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
            account: clone(account),
            operation: clone(existing),
          };
        }
        return {
          status: 'duplicate',
          account: clone(account),
          operation: clone(existing),
        };
      }
    }
    if (
      input.stage !== undefined ||
      input.attempt !== undefined ||
      input.workerId !== undefined
    ) {
      const attempt = [...this.store.attempts.values()].find(
        (a) =>
          a.logicalRunId === input.logicalRunId &&
          a.stage === (input.stage ?? 'COLLECTION') &&
          a.attempt === (input.attempt ?? 0),
      );
      if (
        !attempt ||
        attempt.workerId !== input.workerId ||
        attempt.status !== 'STARTED' ||
        attempt.leaseExpiresAt <= now
      ) {
        return {
          status: 'invalid-ownership-or-state',
          account: clone(account),
        };
      }
    }
    if (account.repairRoundsUsed >= BUDGET_LIMITS.MAX_REPAIR_ROUNDS) {
      return { status: 'limit-reached', account: clone(account) };
    }
    account.repairRoundsUsed += 1;
    account.updatedAt = now;
    let operation: IdempotencyOperationRecord | undefined;
    if (input.operationId !== undefined) {
      operation = {
        logicalRunId: input.logicalRunId,
        operationId: input.operationId,
        operationType: OPERATION_TYPES.REPAIR_ROUND,
        resourceKind: RESOURCE_KINDS.REPAIR,
        payloadFingerprint: resolvedFp,
        status: OPERATION_STATUSES.SETTLED,
        leaseExpiresAt: null,
        settlementOutcome: 'success',
        actualMs: null,
        settledAt: now,
        recoveredAt: null,
        legacyRow: false,
        createdAt: now,
        updatedAt: now,
      };
      this.store.operations.set(
        `${input.logicalRunId}:${input.operationId}`,
        clone(operation),
      );
    }
    this.store.accounts.set(account.logicalRunId, clone(account));
    return { status: 'accepted', account: clone(account), operation };
  }

  async createAttempt(input: {
    logicalRunId: string;
    stage: string;
    attempt: number;
    workerId: string;
    idempotencyScope?: string | null;
    leaseExpiresAt: Date;
  }): Promise<ExecutionAttemptRecord> {
    assertDomain(input);
    const now = new Date();
    await this.recoverExpiredLeases({
      logicalRunId: input.logicalRunId,
      now,
    });
    const liveWindows = [...this.store.windows.values()].some(
      (w) =>
        w.logicalRunId === input.logicalRunId &&
        w.stage === input.stage &&
        w.status === 'OPEN' &&
        w.leaseExpiresAt > now,
    );
    const liveReservations = [...this.store.reservations.values()].some(
      (r) =>
        r.logicalRunId === input.logicalRunId &&
        r.stage === input.stage &&
        r.status === 'RESERVED' &&
        r.leaseExpiresAt > now,
    );
    if (liveWindows || liveReservations) {
      throw new WorkerFenceError(
        'Cannot take over attempt while live ledger resources remain',
      );
    }
    if (
      [...this.store.attempts.values()].some(
        (a) =>
          a.logicalRunId === input.logicalRunId &&
          a.stage === input.stage &&
          a.attempt === input.attempt,
      )
    ) {
      throw new WorkerFenceError('Duplicate execution attempt identity');
    }
    const row: ExecutionAttemptRecord = {
      id: crypto.randomUUID(),
      logicalRunId: input.logicalRunId,
      stage: input.stage,
      attempt: input.attempt,
      workerId: input.workerId,
      status: 'STARTED',
      idempotencyScope: input.idempotencyScope ?? null,
      leaseExpiresAt: input.leaseExpiresAt,
      createdAt: now,
      updatedAt: now,
    };
    this.store.attempts.set(row.id, clone(row));
    return clone(row);
  }
}
export class InMemoryIdempotencyRepository implements IdempotencyRepository {
  constructor(private readonly store: CandidateWorkflowMemoryStore) {}

  async claim(
    input: NewIdempotencyRecord,
    _client?: unknown,
  ): Promise<IdempotencyRecord> {
    const scope = idempotencyScope(
      input.ownerId,
      input.endpoint,
      input.idempotencyKey,
    );
    const existing = this.store.idempotency.get(scope);
    if (existing) {
      const found = await this.assertFingerprint(scope, input.fingerprint);
      return found;
    }
    const now = new Date();
    const row: IdempotencyRecord = {
      scope,
      ownerId: input.ownerId,
      endpoint: input.endpoint,
      idempotencyKey: input.idempotencyKey,
      runId: input.runId ?? null,
      fingerprint: clone(input.fingerprint),
      status: 'in-progress',
      responseStatus: null,
      responseBody: null,
      resultRef: null,
      leaseExpiresAt: input.leaseExpiresAt,
      workerId: input.workerId,
      expiresAt: input.expiresAt,
      createdAt: now,
      updatedAt: now,
    };
    this.store.idempotency.set(scope, clone(row));
    return clone(row);
  }
  async findByScope(scope: string): Promise<IdempotencyRecord | null> {
    const row = this.store.idempotency.get(scope);
    return row ? clone(row) : null;
  }

  async lockByScope(
    _client: unknown,
    scope: string,
  ): Promise<IdempotencyRecord | null> {
    return this.findByScope(scope);
  }

  async assertFingerprint(
    scope: string,
    fingerprint: unknown,
    _client?: unknown,
  ): Promise<IdempotencyRecord> {
    const row = this.store.idempotency.get(scope);
    if (!row) throw new Error(`Idempotency record does not exist: ${scope}`);
    if (!sameJson(row.fingerprint, fingerprint)) {
      throw new IdempotencyFingerprintConflictError(scope);
    }
    return clone(row);
  }

  async complete(
    input: IdempotencyCompletion,
    _client?: unknown,
  ): Promise<IdempotencyRecord> {
    const row = this.store.idempotency.get(input.scope);
    if (!row)
      throw new Error(`Idempotency record does not exist: ${input.scope}`);
    if (row.workerId !== input.workerId) {
      throw new WorkerFenceError('Idempotency worker token does not match');
    }
    if (row.status === 'completed') {
      if (
        row.responseStatus === input.responseStatus &&
        sameJson(row.responseBody, input.responseBody) &&
        row.resultRef === (input.resultRef ?? null)
      ) {
        return clone(row);
      }
      throw new WorkerFenceError('Conflicting completion of a settled record');
    }
    if (row.status !== 'in-progress' || row.leaseExpiresAt <= new Date()) {
      throw new WorkerFenceError('Idempotency lease expired before completion');
    }
    const updated: IdempotencyRecord = {
      ...row,
      status: 'completed',
      responseStatus: input.responseStatus,
      responseBody: clone(input.responseBody),
      resultRef: input.resultRef ?? null,
      leaseExpiresAt: input.leaseExpiresAt ?? row.leaseExpiresAt,
      updatedAt: new Date(),
    };
    this.store.idempotency.set(input.scope, clone(updated));
    return clone(updated);
  }
  async bindRunId(
    scope: string,
    runId: string,
    workerId: string,
    _client?: unknown,
  ): Promise<boolean> {
    const row = this.store.idempotency.get(scope);
    if (
      row === undefined ||
      row.runId !== null ||
      row.status !== 'in-progress' ||
      row.workerId !== workerId ||
      row.leaseExpiresAt <= new Date()
    ) {
      return false;
    }
    const updated: IdempotencyRecord = {
      ...row,
      runId,
      updatedAt: new Date(),
    };
    this.store.idempotency.set(scope, clone(updated));
    return true;
  }

  async markRetryable(
    scope: string,
    workerId: string,
    _client?: unknown,
  ): Promise<boolean> {
    const row = this.store.idempotency.get(scope);
    if (row?.status !== 'in-progress' || row.workerId !== workerId) {
      return false;
    }
    const now = new Date();
    this.store.idempotency.set(scope, {
      ...row,
      status: 'failed-retryable',
      leaseExpiresAt: now,
      updatedAt: now,
    });
    return true;
  }

  async reclaimExpiredLease(
    scope: string,
    newLeaseExpiresAt: Date,
    workerId: string,
    _client?: unknown,
  ): Promise<IdempotencyRecord | null> {
    const row = this.store.idempotency.get(scope);
    if (!row || row.status === 'completed' || row.leaseExpiresAt > new Date()) {
      return null;
    }
    const updated: IdempotencyRecord = {
      ...row,
      status: 'in-progress',
      workerId,
      leaseExpiresAt: newLeaseExpiresAt,
      updatedAt: new Date(),
    };
    this.store.idempotency.set(scope, clone(updated));
    return clone(updated);
  }
}
