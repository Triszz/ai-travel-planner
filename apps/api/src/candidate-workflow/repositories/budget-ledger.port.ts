import type {
  BudgetAccountRecord,
  BudgetReservationRecord,
  BudgetSnapshot,
  ExecutionAttemptRecord,
  ExecutionWindowFinalization,
  ExecutionWindowRecord,
  ExecutionWindowRequest,
  ExecutionWindowResult,
  ExpiredLeaseRecovery,
  IdempotencyOperationRecord,
  LeaseRenewalRequest,
  LeaseRenewalResult,
  OperationClaimRequest,
  OperationDispatchRequest,
  OperationResult,
  OperationSettlementRequest,
  RepairRoundRequest,
  RepairRoundResult,
  ReservationFinalization,
  ReservationRequest,
  ReservationResult,
} from '../persistence.types.js';

/// C2-B / Gate A (T-A19) budget-ledger port.
///
/// Universal lock order for every composed ledger transaction:
///   BudgetAccount FOR UPDATE -> ExecutionAttempt -> IdempotencyOperation
///   -> BudgetReservation -> ExecutionWindow -> IdempotencyRecord.
///
/// PostgreSQL NOW() is the sole authority for persisted lease creation,
/// renewal, expiry and recovery. Process monotonic time is used only by the
/// adapter to measure local elapsed execution time.
export interface BudgetPersistenceRepository {
  getOrCreateAccount(logicalRunId: string): Promise<BudgetAccountRecord>;
  lockAccount(
    client: unknown,
    logicalRunId: string,
  ): Promise<BudgetAccountRecord | null>;
  /// Read-only snapshot computed under the BudgetAccount row lock.
  snapshot(
    logicalRunId: string,
    client?: unknown,
  ): Promise<BudgetSnapshot | null>;
  /// Request-triggered conservative recovery of expired leases for ONE run.
  recoverExpiredLeases(
    input: ExpiredLeaseRecovery,
    client?: unknown,
  ): Promise<BudgetAccountRecord>;
  /// Renew all live resources of one worker under the account lock (D3).
  renewLeases(
    request: LeaseRenewalRequest,
    client?: unknown,
  ): Promise<LeaseRenewalResult>;
  /// Atomically claim a deterministic operation identity (D7). Never commits
  /// a CLAIMED row: the transaction finishes in DISPATCH_AUTHORIZED or SETTLED.
  claimOperation(
    request: OperationClaimRequest,
    client?: unknown,
  ): Promise<OperationResult>;
  markDispatchStarted(
    request: OperationDispatchRequest,
    client?: unknown,
  ): Promise<OperationResult>;
  settleOperation(
    request: OperationSettlementRequest,
    client?: unknown,
  ): Promise<OperationResult>;
  reserveToolCall(
    request: ReservationRequest,
    client?: unknown,
  ): Promise<ReservationResult>;
  finalizeReservation(
    input: ReservationFinalization,
    client?: unknown,
  ): Promise<BudgetReservationRecord>;
  /// Reserve an active execution window for a MODEL operation (0 tool calls).
  reserveExecutionWindow(
    request: ExecutionWindowRequest,
    client?: unknown,
  ): Promise<ExecutionWindowResult>;
  finalizeExecutionWindow(
    input: ExecutionWindowFinalization,
    client?: unknown,
  ): Promise<ExecutionWindowRecord>;
  incrementRepairRound(
    input: RepairRoundRequest,
    client?: unknown,
  ): Promise<RepairRoundResult>;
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
  /// Atomically allocate the next monotonic `COLLECTION` attempt for a claimed
  /// logical run, refusing takeover while another worker holds a live attempt.
  nextCollectionAttempt(input: {
    logicalRunId: string;
    workerId: string;
    now?: Date;
  }): Promise<number>;
  /// Run all mutations inside a single transaction and roll back on throw.
  inTransaction<T>(work: (client: unknown) => Promise<T>): Promise<T>;
}

export type { IdempotencyOperationRecord };
