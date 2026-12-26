-- C2-B pre-flight correction D-4.
--
-- BudgetAccount.logicalRunId is PlanningRun.id (T-A8). The C2-A redundant FK
-- to CandidateShortlist.runId prevented creating a BudgetAccount before a
-- shortlist exists, which conflicts with §2.6 request-time recovery before
-- shortlist creation. PlanningRun.id remains the authoritative logical run
-- identity via BudgetAccount_logicalRunId_run_fkey (ON DELETE CASCADE).
--
-- Only one redundant FOREIGN KEY constraint is dropped. No column, table,
-- index or row is dropped or rewritten.

-- DropForeignKey
ALTER TABLE "BudgetAccount" DROP CONSTRAINT "BudgetAccount_logicalRunId_shortlist_fkey";