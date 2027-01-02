-- C2-B: durable identity primitives for budget-ledger idempotency and fencing.
--
-- BudgetReservation/ExecutionWindow already enforce
-- (logicalRunId, stage, attempt, seq) UNIQUE and reservationId/id PRIMARY KEY.
-- C2-A lacked a run-scoped durable operation identity for repair rounds and
-- per-worker fencing token on IdempotencyRecord. Both are additive only; no
-- existing column, table, index or row is modified or dropped.

CREATE TABLE "IdempotencyOperation" (
    "logicalRunId" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "operationType" TEXT NOT NULL DEFAULT 'repair-round',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdempotencyOperation_pkey" PRIMARY KEY ("logicalRunId","operationId")
);

CREATE INDEX "IdempotencyOperation_logicalRunId_operationType_idx"
    ON "IdempotencyOperation"("logicalRunId", "operationType");

ALTER TABLE "IdempotencyOperation" ADD CONSTRAINT "IdempotencyOperation_logicalRunId_fkey"
    FOREIGN KEY ("logicalRunId") REFERENCES "BudgetAccount"("logicalRunId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Existing in-progress idempotency records predate worker fencing. They are
-- treated as legacy/unfenced and may be reclaimed by a new worker; new claims
-- always set a non-null workerId.
ALTER TABLE "IdempotencyRecord" ADD COLUMN "workerId" TEXT;