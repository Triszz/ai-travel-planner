import {
  BUDGET_LIMITS,
  InvalidLedgerRequestError,
  BudgetLimitError,
  IdempotencyFingerprintConflictError,
  ShortlistVersionConflictError,
  WorkerFenceError,
  type BudgetAccountRecord,
  type BudgetReservationRecord,
  type CandidateItemRecord,
  type CandidateItemUpdate,
  type CandidateShortlistRecord,
  type CandidateShortlistWithItems,
  type ExpiredLeaseRecovery,
  type ExecutionAttemptRecord,
  type ExecutionWindowRecord,
  type IdempotencyCompletion,
  type IdempotencyRecord,
  type NewCandidateItem,
  type NewCandidateShortlist,
  type NewIdempotencyRecord,
  type BudgetSnapshot,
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
import { idempotencyScope } from '../prisma/prisma-mappers.js';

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
  operations: Map<string, { logicalRunId: string; operationId: string }>;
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
  constructor(private readonly store: CandidateWorkflowMemoryStore) {}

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
    const account = await this.getOrCreateAccount(input.logicalRunId);
    let charge = 0;
    for (const w of this.store.windows.values()) {
      if (
        w.logicalRunId === input.logicalRunId &&
        w.status === 'OPEN' &&
        w.leaseExpiresAt <= input.now
      ) {
        w.status = 'EXPIRED';
        charge += w.reservedMs;
      }
    }
    for (const r of this.store.reservations.values()) {
      if (
        r.logicalRunId === input.logicalRunId &&
        r.status === 'RESERVED' &&
        r.leaseExpiresAt <= input.now
      ) {
        r.status = 'FINALIZED';
        r.outcome = 'interrupted';
      }
    }
    for (const a of this.store.attempts.values()) {
      if (
        a.logicalRunId === input.logicalRunId &&
        a.status === 'STARTED' &&
        a.leaseExpiresAt <= input.now
      ) {
        a.status = 'EXPIRED';
      }
    }
    if (charge > 0) {
      account.activeMsUsed += charge;
      account.updatedAt = new Date();
      this.store.accounts.set(account.logicalRunId, clone(account));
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

  async reserveToolCall(
    request: ReservationRequest,
  ): Promise<ReservationResult> {
    assertDomain(request);
    if (request.seq !== undefined && request.seq < 1)
      throw new InvalidLedgerRequestError('seq must be positive');
    if (request.leaseExpiresAt.getTime() <= Date.now())
      throw new InvalidLedgerRequestError('lease must be in the future');
    const account = await this.recoverExpiredLeases({
      logicalRunId: request.logicalRunId,
      now: new Date(),
    });
    const attempt = [...this.store.attempts.values()].find(
      (a) =>
        a.logicalRunId === request.logicalRunId &&
        a.stage === request.stage &&
        a.attempt === request.attempt,
    );
    if (
      !attempt ||
      attempt.workerId !== request.workerId ||
      attempt.status !== 'STARTED' ||
      attempt.leaseExpiresAt <= new Date()
    ) {
      throw new WorkerFenceError('Reservation worker is not the current owner');
    }
    const reservedCalls = [...this.store.reservations.values()].filter(
      (r) => r.logicalRunId === request.logicalRunId && r.status === 'RESERVED',
    ).length;
    if (account.toolCallsUsed + reservedCalls >= BUDGET_LIMITS.MAX_TOOL_CALLS) {
      throw new BudgetLimitError(
        'tool-calls',
        'Tool-call budget exhausted (12)',
      );
    }
    const reservedMs = [...this.store.windows.values()]
      .filter(
        (w) => w.logicalRunId === request.logicalRunId && w.status === 'OPEN',
      )
      .reduce((sum, w) => sum + w.reservedMs, 0);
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
    const now = new Date();
    const reservation: BudgetReservationRecord = {
      reservationId: crypto.randomUUID(),
      logicalRunId: request.logicalRunId,
      stage: request.stage,
      attempt: request.attempt,
      seq,
      workerId: request.workerId,
      status: 'RESERVED',
      outcome: null,
      leaseExpiresAt: request.leaseExpiresAt,
      createdAt: now,
      updatedAt: now,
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
      leaseExpiresAt: request.leaseExpiresAt,
      createdAt: now,
      updatedAt: now,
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
    };
  }

  async finalizeReservation(
    input: ReservationFinalization,
  ): Promise<BudgetReservationRecord> {
    await this.recoverExpiredLeases({
      logicalRunId: input.logicalRunId,
      now: new Date(),
    });
    const reservation = this.store.reservations.get(input.reservationId);
    if (!reservation || reservation.workerId !== input.workerId) {
      throw new WorkerFenceError(
        'Reservation worker does not match fencing token',
      );
    }
    const attempt = [...this.store.attempts.values()].find(
      (a) =>
        a.logicalRunId === reservation.logicalRunId &&
        a.stage === reservation.stage &&
        a.attempt === reservation.attempt,
    );
    if (
      !attempt ||
      attempt.workerId !== input.workerId ||
      attempt.status !== 'STARTED' ||
      attempt.leaseExpiresAt <= new Date()
    ) {
      throw new WorkerFenceError('Fencing token superseded or expired');
    }
    const window = [...this.store.windows.values()].find(
      (w) =>
        w.logicalRunId === reservation.logicalRunId &&
        w.stage === reservation.stage &&
        w.attempt === reservation.attempt &&
        w.seq === reservation.seq &&
        w.workerId === input.workerId &&
        w.status === 'OPEN',
    );
    if (reservation.status === 'FINALIZED') {
      if (
        reservation.outcome === input.outcome &&
        window === undefined &&
        [...this.store.windows.values()].some(
          (w) =>
            w.logicalRunId === reservation.logicalRunId &&
            w.stage === reservation.stage &&
            w.attempt === reservation.attempt &&
            w.seq === reservation.seq &&
            w.status === 'CLOSED' &&
            w.actualMs === input.actualMs,
        )
      ) {
        return clone(reservation);
      }
      throw new WorkerFenceError(
        'Conflicting finalization of a settled reservation',
      );
    }
    if (reservation.status !== 'RESERVED' || !window) {
      throw new WorkerFenceError('Reservation or window is no longer open');
    }
    if (input.actualMs > window.reservedMs) {
      throw new WorkerFenceError('actualMs exceeds reserved window');
    }
    reservation.status = 'FINALIZED';
    reservation.outcome = input.outcome;
    reservation.updatedAt = new Date();
    window.status = 'CLOSED';
    window.actualMs = input.actualMs;
    const account = this.store.accounts.get(input.logicalRunId);
    if (account) {
      account.activeMsUsed += input.actualMs;
      account.updatedAt = new Date();
    }
    return clone(reservation);
  }

  async incrementRepairRound(
    input: RepairRoundRequest,
  ): Promise<RepairRoundResult> {
    const account = await this.recoverExpiredLeases({
      logicalRunId: input.logicalRunId,
      now: new Date(),
    });
    if (input.operationId !== undefined) {
      const key = `${input.logicalRunId}:${input.operationId}`;
      if (this.store.operations.has(key)) {
        return { status: 'duplicate', account: clone(account) };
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
        attempt.leaseExpiresAt <= new Date()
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
    account.updatedAt = new Date();
    if (input.operationId !== undefined) {
      this.store.operations.set(`${input.logicalRunId}:${input.operationId}`, {
        logicalRunId: input.logicalRunId,
        operationId: input.operationId,
      });
    }
    this.store.accounts.set(account.logicalRunId, clone(account));
    return { status: 'accepted', account: clone(account) };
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
    const now = new Date();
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

  async claim(input: NewIdempotencyRecord): Promise<IdempotencyRecord> {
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
  ): Promise<IdempotencyRecord> {
    const row = this.store.idempotency.get(scope);
    if (!row) throw new Error(`Idempotency record does not exist: ${scope}`);
    if (JSON.stringify(row.fingerprint) !== JSON.stringify(fingerprint)) {
      throw new IdempotencyFingerprintConflictError(scope);
    }
    return clone(row);
  }

  async complete(input: IdempotencyCompletion): Promise<IdempotencyRecord> {
    const row = this.store.idempotency.get(input.scope);
    if (!row)
      throw new Error(`Idempotency record does not exist: ${input.scope}`);
    if (row.workerId !== input.workerId) {
      throw new WorkerFenceError('Idempotency worker token does not match');
    }
    if (row.status === 'completed') {
      if (
        row.responseStatus === input.responseStatus &&
        JSON.stringify(row.responseBody) ===
          JSON.stringify(input.responseBody) &&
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
  async reclaimExpiredLease(
    scope: string,
    newLeaseExpiresAt: Date,
    workerId: string,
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
