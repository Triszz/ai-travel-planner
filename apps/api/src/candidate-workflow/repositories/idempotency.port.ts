import type {
  IdempotencyCompletion,
  IdempotencyRecord,
  NewIdempotencyRecord,
} from '../persistence.types.js';

/// C2-B durable idempotency port (relational, separate from in-memory Save).
///
/// Lock order when composing with the budget ledger: BudgetAccount first,
/// then IdempotencyRecord/IdempotencyOperation by scope/operationId.
export interface IdempotencyRepository {
  /// Atomically claims the deterministic scope or returns the existing record
  /// for the same fingerprint. Throws IdempotencyFingerprintConflictError on
  /// reuse of the same scope with a different fingerprint.
  claim(
    input: NewIdempotencyRecord,
    client?: unknown,
  ): Promise<IdempotencyRecord>;
  findByScope(scope: string): Promise<IdempotencyRecord | null>;
  lockByScope(
    client: unknown,
    scope: string,
  ): Promise<IdempotencyRecord | null>;
  assertFingerprint(
    scope: string,
    fingerprint: unknown,
    client?: unknown,
  ): Promise<IdempotencyRecord>;
  complete(
    input: IdempotencyCompletion,
    client?: unknown,
  ): Promise<IdempotencyRecord>;
  reclaimExpiredLease(
    scope: string,
    newLeaseExpiresAt: Date,
    workerId: string,
    client?: unknown,
  ): Promise<IdempotencyRecord | null>;
}
