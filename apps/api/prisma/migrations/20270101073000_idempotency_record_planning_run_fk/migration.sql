-- F4 B3a foreign-key alignment (T-PB-F4-B3A-PLANNINGRUN-FK-MIGRATION-AND-SCHEMA-REMEDIATION-20).
--
-- DQ-01: "IdempotencyRecord"."runId" must reference "PlanningRun"("id"),
-- not "CandidateShortlist"("runId"). B3a claims with runId = NULL, creates the
-- PlanningRun, and binds runId inside one transaction before any shortlist
-- exists; the previous FK therefore rejected every B3a bind with 23503.
--
-- DQ-02: ON DELETE CASCADE is limited to run-owned IdempotencyRecord rows
-- whose "runId" equals a deleted PlanningRun.id. Historical rows with
-- "runId" IS NULL are untouched and remain unrelated to any run.
--
-- Transactionality: Prisma 7.10.1 (schema-engine d1b3f37) splits PostgreSQL
-- migration.sql into individual statements and sends each via simple_query,
-- so each statement commits on its own unless this file declares an explicit
-- transaction boundary. This migration therefore uses BEGIN / COMMIT so that
-- a failure in any statement below rolls back the DROP CONSTRAINT as well;
-- no migration can leave the old constraint dropped alone.
BEGIN;

-- Serialize against concurrent writers before the compatibility guard and hold
-- the lock through COMMIT, so no row can be inserted/updated/deleted between
-- the guard and ADD CONSTRAINT. SHARE ROW EXCLUSIVE conflicts with ROW
-- EXCLUSIVE (INSERT/UPDATE/DELETE on IdempotencyRecord) and with SHARE ROW
-- EXCLUSIVE from concurrent migration attempts.
LOCK TABLE "IdempotencyRecord", "PlanningRun" IN SHARE ROW EXCLUSIVE MODE;

-- Pre-DDL compatibility guard: validate every existing non-null runId against
-- the complete relation chain before replacing the constraint. The old FK
-- proves CandidateShortlist.runId exists; this additionally proves that the
-- referenced shortlist's own FK to PlanningRun.id is satisfied, so the new FK
-- cannot fail on historical rows. NULL runId rows are ignored by design.
DO $$
DECLARE
  v_orphans bigint;
BEGIN
  SELECT count(*) INTO v_orphans
  FROM "IdempotencyRecord" ir
  WHERE ir."runId" IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM "PlanningRun" pr WHERE pr."id" = ir."runId"
    );

  IF v_orphans > 0 THEN
    RAISE EXCEPTION
      'F4 FK remediation: % IdempotencyRecord.runId values have no PlanningRun.id',
      v_orphans;
  END IF;
END $$;

-- Replace only the intended constraint; all other constraints, columns,
-- indexes and data are unchanged.
ALTER TABLE "IdempotencyRecord" DROP CONSTRAINT "IdempotencyRecord_runId_fkey";

ALTER TABLE "IdempotencyRecord"
  ADD CONSTRAINT "IdempotencyRecord_runId_fkey"
  FOREIGN KEY ("runId") REFERENCES "PlanningRun"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
