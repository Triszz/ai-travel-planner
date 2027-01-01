export const PLANNING_RUN_TRANSACTION_ABORTED = Symbol(
  'PLANNING_RUN_TRANSACTION_ABORTED',
);

/**
 * Thrown inside an atomic creation transaction to force an immediate rollback
 * without leaking a partially written claim or PlanningRun.
 */
export class PlanningRunTransactionAbortError extends Error {
  constructor(readonly reason: string) {
    super(`Planning run creation transaction aborted: ${reason}`);
    this.name = 'PlanningRunTransactionAbortError';
  }
}

/**
 * B3a guarded binding failure: the claimed IdempotencyRecord could not be
 * bound to the newly created PlanningRun because another worker took over the
 * scope (or the ownership predicate no longer matches).
 */
export class IdempotencyBindConflictError extends Error {
  constructor(readonly scope: string) {
    super(`Idempotency claim could not be bound to a planning run: ${scope}`);
    this.name = 'IdempotencyBindConflictError';
  }
}
