import type {
  BudgetAccountRecord,
  BudgetReservationRecord,
  CandidateItemRecord,
  CandidateShortlistRecord,
  CandidateShortlistWithItems,
  ExpiredLeaseRecovery,
  ExecutionAttemptRecord,
  ExecutionWindowRecord,
  NewCandidateItem,
  NewCandidateShortlist,
  NewIdempotencyRecord,
  RepairRoundRequest,
  ReservationFinalization,
  ReservationRequest,
  ReservationResult,
  ShortlistConfirmation,
  ShortlistStateUpdate,
  CandidateItemUpdate,
  IdempotencyCompletion,
  IdempotencyRecord,
} from '../persistence.types.js';

/// Persistence primitive for one shortlist per logical PlanningRun.
///
/// Exists for C2-B/C3/C4 transactional state transitions and If-Match version
/// checks; no state-machine service exists in C2-A.
export interface CandidateShortlistRepository {
  create(
    input: NewCandidateShortlist,
    client?: unknown,
  ): Promise<CandidateShortlistRecord>;
  findByRunId(runId: string): Promise<CandidateShortlistRecord | null>;
  findById(id: string): Promise<CandidateShortlistRecord | null>;
  loadWithItems(
    runId: string,
    client?: unknown,
  ): Promise<CandidateShortlistWithItems | null>;
  /// Runs `work` in one transaction; pass the client to every call inside it.
  inTransaction<T>(work: (client: unknown) => Promise<T>): Promise<T>;
  /// Acquires SELECT ... FOR UPDATE on the CandidateShortlist row inside an
  /// existing transaction and returns the locked row.
  lockByRunId(
    client: unknown,
    runId: string,
  ): Promise<CandidateShortlistRecord | null>;
  updateState(
    input: ShortlistStateUpdate & { runId: string },
    client?: unknown,
  ): Promise<CandidateShortlistRecord>;
  recordConfirmation(
    input: ShortlistConfirmation & { runId: string },
    client?: unknown,
  ): Promise<CandidateShortlistRecord>;
}

/// Persistence primitive for stable candidate rows.
export interface CandidateItemRepository {
  createMany(
    items: NewCandidateItem[],
    client?: unknown,
  ): Promise<CandidateItemRecord[]>;
  findByCandidateId(candidateId: string): Promise<CandidateItemRecord | null>;
  updateSelectionAndPin(
    input: CandidateItemUpdate,
    client?: unknown,
  ): Promise<CandidateItemRecord>;
}

/// Persistence primitive for the shared durable budget counters.
///
/// All methods are called by C2-B, not by AgentLoop in C2-A.
export interface BudgetPersistenceRepository {
  getOrCreateAccount(logicalRunId: string): Promise<BudgetAccountRecord>;
  lockAccount(
    client: unknown,
    logicalRunId: string,
  ): Promise<BudgetAccountRecord | null>;
  /// Atomically locks the account row, increments tool-call/time counters and
  /// sequence numbers, and inserts reservation + execution window rows.
  reserveToolCall(
    request: ReservationRequest,
    client?: unknown,
  ): Promise<ReservationResult>;
  /// Finalizes only when workerId still matches the current fencing token and
  /// the lease has not been superseded.
  finalizeReservation(
    input: ReservationFinalization,
    client?: unknown,
  ): Promise<BudgetReservationRecord>;
  incrementRepairRound(
    input: RepairRoundRequest,
    client?: unknown,
  ): Promise<BudgetAccountRecord>;
  createAttempt(
    input: {
      logicalRunId: string;
      stage: string;
      attempt: number;
      workerId: string;
      idempotencyScope?: string | null;
      leaseExpiresAt: Date;
    },
    client?: unknown,
  ): Promise<ExecutionAttemptRecord>;
  recoverExpiredLeases(
    input: ExpiredLeaseRecovery,
    client?: unknown,
  ): Promise<{
    reservations: BudgetReservationRecord[];
    windows: ExecutionWindowRecord[];
    attempts: ExecutionAttemptRecord[];
  }>;
}

/// Persistence primitive for durable idempotency keys.
export interface IdempotencyRepository {
  /// Inserts the unique (ownerId, endpoint, idempotencyKey) scope or returns
  /// null when another caller already claimed it.
  claim(input: NewIdempotencyRecord): Promise<IdempotencyRecord | null>;
  findByScope(scope: string): Promise<IdempotencyRecord | null>;
  /// Locks the record with SELECT ... FOR UPDATE inside an existing
  /// transaction; returns null if absent.
  lockByScope(
    client: unknown,
    scope: string,
  ): Promise<IdempotencyRecord | null>;
  /// Rejects reuse of an existing scope with a different fingerprint.
  assertFingerprint(
    scope: string,
    fingerprint: unknown,
    client?: unknown,
  ): Promise<IdempotencyRecord>;
  /// Rejects a different fingerprint for the same scope.
  complete(
    input: IdempotencyCompletion,
    client?: unknown,
  ): Promise<IdempotencyRecord>;
  reclaimExpiredLease(
    scope: string,
    newLeaseExpiresAt: Date,
    client?: unknown,
  ): Promise<IdempotencyRecord | null>;
}
