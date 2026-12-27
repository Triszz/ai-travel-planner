-- Gate A (T-A19): C2-B durable budget ledger remediation.
-- Additive only; historical rows are preserved with legacyRow = true and
-- operationId = NULL (never replayable through the new protocol).
--
-- Transaction boundary and pre-guard table locks:
-- Prisma applies each migration inside one implicit transaction, so no
-- BEGIN/COMMIT may appear here. SHARE ROW EXCLUSIVE on all affected ledger
-- tables is acquired BEFORE the historical audit guard and held through
-- backfill, constraint creation and transaction completion. It conflicts
-- with ROW EXCLUSIVE (INSERT/UPDATE/DELETE) and SHARE UPDATE EXCLUSIVE
-- (DDL/concurrent index creation), so no concurrent writer can invalidate
-- the 1:1 audit result between guard and commit.

LOCK TABLE "BudgetAccount", "BudgetReservation", "ExecutionWindow",
            "ExecutionAttempt", "IdempotencyOperation"
  IN SHARE ROW EXCLUSIVE MODE;

-- =========================================================================
-- 0. FAIL-CLOSED HISTORICAL AUDIT GUARD (corrected alias r."attempt" = w."attempt")
-- =========================================================================
DO $$
DECLARE
  v_total_r bigint;
  v_total_w bigint;
  v_exact   bigint;
  v_bad     bigint;
BEGIN
  SELECT count(*) INTO v_total_r FROM "BudgetReservation";
  SELECT count(*) INTO v_total_w FROM "ExecutionWindow";
  SELECT count(*) INTO v_exact
    FROM "BudgetReservation" r
    JOIN "ExecutionWindow" w
      ON w."logicalRunId" = r."logicalRunId"
     AND w."stage"        = r."stage"
     AND w."attempt"      = r."attempt"
     AND w."seq"          = r."seq"
     AND w."workerId"     = r."workerId";

  SELECT count(*) INTO v_bad FROM (
    SELECT w."id" AS row_id
      FROM "ExecutionWindow" w
      LEFT JOIN "BudgetReservation" r
        ON r."logicalRunId" = w."logicalRunId"
       AND r."stage"        = w."stage"
       AND r."attempt"      = w."attempt"
       AND r."seq"          = w."seq"
       AND r."workerId"     = w."workerId"
     GROUP BY w."id"
    HAVING count(r."reservationId") <> 1
    UNION ALL
    SELECT r."reservationId" AS row_id
      FROM "BudgetReservation" r
      LEFT JOIN "ExecutionWindow" w
        ON w."logicalRunId" = r."logicalRunId"
       AND w."stage"        = r."stage"
       AND w."attempt"      = r."attempt"
       AND w."seq"          = r."seq"
       AND w."workerId"     = r."workerId"
     GROUP BY r."reservationId"
    HAVING count(w."id") <> 1
    UNION ALL
    SELECT r."reservationId" AS row_id
      FROM "BudgetReservation" r
      JOIN "ExecutionWindow" w
        ON w."logicalRunId" = r."logicalRunId"
       AND w."stage"        = r."stage"
       AND w."attempt"      = r."attempt"
       AND w."seq"          = r."seq"
     WHERE r."workerId" <> w."workerId"
  ) violations;

  IF v_total_r <> v_total_w OR v_exact <> v_total_r OR v_bad <> 0 THEN
    RAISE EXCEPTION
      'C2-B backfill guard FAILED: reservations=%, windows=%, exact_1to1=%, violations=%',
      v_total_r, v_total_w, v_exact, v_bad;
  END IF;
END $$;

-- =========================================================================
-- 1. ADDITIVE COLUMNS (nullable first; backfill; then constrain)
-- =========================================================================
ALTER TABLE "IdempotencyOperation"
  ADD COLUMN "legacyRow"           BOOLEAN      NOT NULL DEFAULT false,
  ADD COLUMN "payloadFingerprint"  TEXT         NULL,
  ADD COLUMN "status"              TEXT         NOT NULL DEFAULT 'CLAIMED',
  ADD COLUMN "resourceKind"        TEXT         NOT NULL DEFAULT 'REPAIR',
  ADD COLUMN "leaseExpiresAt"      TIMESTAMP(3) NULL,
  ADD COLUMN "settlementOutcome"   TEXT         NULL,
  ADD COLUMN "actualMs"            INTEGER      NULL,
  ADD COLUMN "settledAt"           TIMESTAMP(3) NULL,
  ADD COLUMN "recoveredAt"         TIMESTAMP(3) NULL,
  ADD COLUMN "updatedAt"           TIMESTAMP(3) NOT NULL DEFAULT (NOW() AT TIME ZONE 'UTC');

ALTER TABLE "BudgetReservation"
  ADD COLUMN "operationId"  TEXT    NULL,
  ADD COLUMN "legacyRow"    BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "resourceKind" TEXT    NOT NULL DEFAULT 'TOOL';

ALTER TABLE "ExecutionWindow"
  ADD COLUMN "operationId"   TEXT    NULL,
  ADD COLUMN "reservationId" TEXT    NULL,
  ADD COLUMN "legacyRow"     BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "resourceKind"  TEXT    NOT NULL DEFAULT 'TOOL';

-- =========================================================================
-- 2. 1:1 BACKFILL (preserve legacy NULL operationId semantics)
-- =========================================================================
UPDATE "IdempotencyOperation"
SET "legacyRow"          = true,
    "payloadFingerprint" = NULL,
    "status"             = 'SETTLED',
    "resourceKind"       = 'REPAIR',
    "settledAt"          = "createdAt",
    "updatedAt"          = NOW() AT TIME ZONE 'UTC';

UPDATE "ExecutionWindow" w
SET "reservationId" = r."reservationId",
    "legacyRow"     = true,
    "resourceKind"  = 'TOOL',
    "operationId"   = NULL
FROM "BudgetReservation" r
WHERE r."logicalRunId" = w."logicalRunId"
  AND r."stage"        = w."stage"
  AND r."attempt"      = w."attempt"
  AND r."seq"          = w."seq"
  AND r."workerId"     = w."workerId";

UPDATE "BudgetReservation"
SET "legacyRow" = true, "resourceKind" = 'TOOL', "operationId" = NULL;

-- =========================================================================
-- 3. UNIQUE INDEXES (targets created before composite FKs)
-- =========================================================================
CREATE UNIQUE INDEX "IdempotencyOperation_run_op_kind_key"
  ON "IdempotencyOperation"("logicalRunId", "operationId", "resourceKind");
CREATE UNIQUE INDEX "BudgetReservation_run_op_key"
  ON "BudgetReservation"("logicalRunId", "operationId");
CREATE UNIQUE INDEX "BudgetReservation_run_op_kind_key"
  ON "BudgetReservation"("logicalRunId", "operationId", "resourceKind");
CREATE UNIQUE INDEX "BudgetReservation_run_op_res_key"
  ON "BudgetReservation"("logicalRunId", "operationId", "reservationId");
CREATE UNIQUE INDEX "ExecutionWindow_run_op_key"
  ON "ExecutionWindow"("logicalRunId", "operationId");
CREATE UNIQUE INDEX "ExecutionWindow_reservationId_key"
  ON "ExecutionWindow"("reservationId");
CREATE INDEX "IdempotencyOperation_status_lease_idx"
  ON "IdempotencyOperation"("status", "leaseExpiresAt");

-- =========================================================================
-- 4. COMPOSITE FKs (MATCH SIMPLE is intentional: legacy NULL operationId and
--    model-window NULL reservationId bypass FK validation; row-shape CHECK
--    constraints below enforce which NULL combinations are legal)
-- =========================================================================
ALTER TABLE "BudgetReservation"
  ADD CONSTRAINT "BudgetReservation_operation_fkey"
  FOREIGN KEY ("logicalRunId", "operationId", "resourceKind")
  REFERENCES "IdempotencyOperation"("logicalRunId", "operationId", "resourceKind")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "ExecutionWindow"
  ADD CONSTRAINT "ExecutionWindow_operation_fkey"
  FOREIGN KEY ("logicalRunId", "operationId", "resourceKind")
  REFERENCES "IdempotencyOperation"("logicalRunId", "operationId", "resourceKind")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "ExecutionWindow"
  ADD CONSTRAINT "ExecutionWindow_tool_link_fkey"
  FOREIGN KEY ("logicalRunId", "operationId", "reservationId")
  REFERENCES "BudgetReservation"("logicalRunId", "operationId", "reservationId")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

-- =========================================================================
-- 5. SINGLE-ROW CHECK CONSTRAINTS (non-tautological)
-- =========================================================================
ALTER TABLE "IdempotencyOperation"
  ADD CONSTRAINT "IdempotencyOperation_type_chk"
  CHECK ("operationType" IN ('repair-round','tool-dispatch','model-operation')),
  ADD CONSTRAINT "IdempotencyOperation_kind_chk"
  CHECK (
    ("operationType" = 'repair-round'      AND "resourceKind" = 'REPAIR')
    OR ("operationType" = 'tool-dispatch'  AND "resourceKind" = 'TOOL')
    OR ("operationType" = 'model-operation' AND "resourceKind" = 'MODEL')
  ),
  ADD CONSTRAINT "IdempotencyOperation_state_chk"
  CHECK ("status" IN ('CLAIMED','DISPATCH_AUTHORIZED','DISPATCH_STARTED','SETTLED','UNCERTAIN','RECOVERED')),
  ADD CONSTRAINT "IdempotencyOperation_legacy_chk"
  CHECK (("legacyRow" = true  AND "payloadFingerprint" IS NULL AND "status" = 'SETTLED')
      OR ("legacyRow" = false AND "payloadFingerprint" IS NOT NULL)),
  ADD CONSTRAINT "IdempotencyOperation_fingerprint_chk"
  CHECK ("payloadFingerprint" IS NULL OR "payloadFingerprint" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "IdempotencyOperation_outcome_chk"
  CHECK ("settlementOutcome" IS NULL OR "settlementOutcome" IN
         ('success','failure','timeout','invalid-arguments','interrupted','cancelled')),
  ADD CONSTRAINT "IdempotencyOperation_actualMs_chk"
  CHECK ("actualMs" IS NULL OR ("actualMs" >= 0 AND "actualMs" <= 90000)),
  ADD CONSTRAINT "IdempotencyOperation_lease_chk"
  CHECK ("status" IN ('SETTLED','RECOVERED') OR "leaseExpiresAt" IS NOT NULL);

ALTER TABLE "BudgetReservation"
  ADD CONSTRAINT "BudgetReservation_kind_chk" CHECK ("resourceKind" = 'TOOL'),
  ADD CONSTRAINT "BudgetReservation_legacy_chk"
  CHECK (("legacyRow" = true  AND "operationId" IS NULL)
      OR ("legacyRow" = false AND "operationId" IS NOT NULL)),
  ADD CONSTRAINT "BudgetReservation_state_chk"
  CHECK ("status" IN ('RESERVED','FINALIZED')),
  ADD CONSTRAINT "BudgetReservation_outcome_chk"
  CHECK ("outcome" IS NULL OR "outcome" IN
         ('success','failure','timeout','invalid-arguments','interrupted','cancelled')),
  ADD CONSTRAINT "BudgetReservation_domain_chk"
  CHECK ("attempt" >= 0 AND "seq" >= 1);

ALTER TABLE "ExecutionWindow"
  ADD CONSTRAINT "ExecutionWindow_legacy_chk"
  CHECK (("legacyRow" = true  AND "operationId" IS NULL AND "resourceKind" = 'TOOL'
             AND "reservationId" IS NOT NULL)
      OR ("legacyRow" = false AND "operationId" IS NOT NULL AND (
            ("resourceKind" = 'TOOL'  AND "reservationId" IS NOT NULL)
         OR ("resourceKind" = 'MODEL' AND "reservationId" IS NULL)))),
  ADD CONSTRAINT "ExecutionWindow_kind_chk"
  CHECK ("resourceKind" IN ('TOOL','MODEL')),
  ADD CONSTRAINT "ExecutionWindow_state_chk"
  CHECK ("status" IN ('OPEN','CLOSED','EXPIRED')),
  ADD CONSTRAINT "ExecutionWindow_ms_chk"
  CHECK ("reservedMs" > 0 AND "reservedMs" <= 90000
           AND ("actualMs" IS NULL OR ("actualMs" >= 0 AND "actualMs" <= "reservedMs"))),
  ADD CONSTRAINT "ExecutionWindow_domain_chk"
  CHECK ("attempt" >= 0 AND "seq" >= 1);

ALTER TABLE "ExecutionAttempt"
  ADD CONSTRAINT "ExecutionAttempt_state_chk"
  CHECK ("status" IN ('STARTED','SUCCEEDED','FAILED','EXPIRED'));

ALTER TABLE "BudgetAccount"
  ADD CONSTRAINT "BudgetAccount_counters_chk"
  CHECK ("toolCallsUsed" >= 0 AND "toolCallsUsed" <= 12
     AND "repairRoundsUsed" >= 0 AND "repairRoundsUsed" <= 2
     AND "activeMsUsed" >= 0 AND "activeMsUsed" <= 90000
     AND "nextToolSeq" >= 1 AND "nextWindowSeq" >= 1);

-- =========================================================================
-- 6. POST-DDL GUARD
-- =========================================================================
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "IdempotencyOperation" WHERE "status" = 'CLAIMED') THEN
    RAISE EXCEPTION 'C2-B: committed CLAIMED row is invalid';
  END IF;
  IF EXISTS (SELECT 1 FROM "ExecutionWindow" w
             WHERE w."reservationId" IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM "BudgetReservation" r
                  WHERE r."reservationId" = w."reservationId"
                    AND r."logicalRunId" = w."logicalRunId"
                    AND r."operationId" IS NOT DISTINCT FROM w."operationId")) THEN
    RAISE EXCEPTION 'C2-B: dangling window link';
  END IF;
END $$;

-- Cross-table invariants enforced transactionally by repository code under
-- BudgetAccount FOR UPDATE (NOT declaratively by PostgreSQL):
--   * exactly 1 reservation + 1 linked window for each tool-dispatch operation;
--   * exactly 1 window (reservationId NULL) for each model-operation;
--   * 0 resources for each repair-round operation;
--   * operation state transitions, lease fencing/heartbeat, conservative
--     recovery charging, and budget-counter consistency across all tables.
