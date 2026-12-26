import type {
  BudgetAccountRecord,
  BudgetReservationRecord,
  BudgetSnapshot,
  ExpiredLeaseRecovery,
  ExecutionAttemptRecord,
  RepairRoundRequest,
  RepairRoundResult,
  ReservationFinalization,
  ReservationRequest,
  ReservationResult,
} from '../persistence.types.js';

/// C2-B budget-ledger port. The single implementation is
/// PrismaBudgetPersistenceRepository; this interface exists so unit tests can
/// exercise the domain arithmetic with a locked in-memory double, while all
/// concurrency evidence comes from PostgreSQL.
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
  reserveToolCall(
    request: ReservationRequest,
    client?: unknown,
  ): Promise<ReservationResult>;
  finalizeReservation(
    input: ReservationFinalization,
    client?: unknown,
  ): Promise<BudgetReservationRecord>;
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
  /// Run all mutations inside a single transaction and roll back on throw.
  inTransaction<T>(work: (client: unknown) => Promise<T>): Promise<T>;
}
