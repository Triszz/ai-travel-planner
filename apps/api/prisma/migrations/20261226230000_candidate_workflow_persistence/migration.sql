-- Candidate Workflow Additive Persistence Foundation (T-A15 / C2-A).
--
-- Additive only: one nullable column on "Plan", seven new tables, their
-- indexes/unique constraints and foreign keys. No existing column or table is
-- dropped, renamed or rewritten. No existing data is touched.
--
-- Concurrency-critical counters and reservation state are relational columns,
-- not JSON. JSON columns hold flexible model payloads only.
--
-- Pin ("CandidateItem.pinned") is a persisted boolean with no approved
-- semantics. Shortlist expiry is optional and no TTL policy is implemented.
-- Budget enforcement and the H1 confirmation gate remain unimplemented.
-- AlterTable
ALTER TABLE "Plan" ADD COLUMN     "shortlistRunId" TEXT;

-- CreateTable
CREATE TABLE "CandidateShortlist" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "groupId" TEXT,
    "status" TEXT NOT NULL,
    "stage" TEXT,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "confirmedAt" TIMESTAMP(3),
    "confirmedBy" TEXT,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CandidateShortlist_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CandidateItem" (
    "candidateId" TEXT NOT NULL,
    "shortlistId" TEXT NOT NULL,
    "placeId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "scores" JSONB NOT NULL,
    "reasoning" JSONB NOT NULL,
    "selection" BOOLEAN NOT NULL DEFAULT true,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "provenance" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CandidateItem_pkey" PRIMARY KEY ("candidateId")
);

-- CreateTable
CREATE TABLE "BudgetAccount" (
    "logicalRunId" TEXT NOT NULL,
    "toolCallsUsed" INTEGER NOT NULL DEFAULT 0,
    "repairRoundsUsed" INTEGER NOT NULL DEFAULT 0,
    "activeMsUsed" INTEGER NOT NULL DEFAULT 0,
    "nextToolSeq" INTEGER NOT NULL DEFAULT 1,
    "nextWindowSeq" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BudgetAccount_pkey" PRIMARY KEY ("logicalRunId")
);

-- CreateTable
CREATE TABLE "BudgetReservation" (
    "reservationId" TEXT NOT NULL,
    "logicalRunId" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "seq" INTEGER NOT NULL,
    "workerId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RESERVED',
    "outcome" TEXT,
    "leaseExpiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BudgetReservation_pkey" PRIMARY KEY ("reservationId")
);

-- CreateTable
CREATE TABLE "ExecutionWindow" (
    "id" TEXT NOT NULL,
    "logicalRunId" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "seq" INTEGER NOT NULL,
    "workerId" TEXT NOT NULL,
    "reservedMs" INTEGER NOT NULL,
    "actualMs" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "leaseExpiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExecutionWindow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExecutionAttempt" (
    "id" TEXT NOT NULL,
    "logicalRunId" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "workerId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'STARTED',
    "idempotencyScope" TEXT,
    "leaseExpiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExecutionAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdempotencyRecord" (
    "scope" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "runId" TEXT,
    "fingerprint" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'in-progress',
    "responseStatus" INTEGER,
    "responseBody" JSONB,
    "resultRef" TEXT,
    "leaseExpiresAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdempotencyRecord_pkey" PRIMARY KEY ("scope")
);

-- CreateIndex
CREATE UNIQUE INDEX "CandidateShortlist_runId_key" ON "CandidateShortlist"("runId");

-- CreateIndex
CREATE INDEX "CandidateShortlist_ownerId_createdAt_idx" ON "CandidateShortlist"("ownerId", "createdAt");

-- CreateIndex
CREATE INDEX "CandidateShortlist_status_expiresAt_idx" ON "CandidateShortlist"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "CandidateItem_shortlistId_selection_idx" ON "CandidateItem"("shortlistId", "selection");

-- CreateIndex
CREATE UNIQUE INDEX "CandidateItem_shortlistId_placeId_key" ON "CandidateItem"("shortlistId", "placeId");

-- CreateIndex
CREATE UNIQUE INDEX "CandidateItem_shortlistId_ordinal_key" ON "CandidateItem"("shortlistId", "ordinal");

-- CreateIndex
CREATE INDEX "BudgetReservation_logicalRunId_status_leaseExpiresAt_idx" ON "BudgetReservation"("logicalRunId", "status", "leaseExpiresAt");

-- CreateIndex
CREATE INDEX "BudgetReservation_logicalRunId_reservationId_idx" ON "BudgetReservation"("logicalRunId", "reservationId");

-- CreateIndex
CREATE UNIQUE INDEX "BudgetReservation_logicalRunId_stage_attempt_seq_key" ON "BudgetReservation"("logicalRunId", "stage", "attempt", "seq");

-- CreateIndex
CREATE INDEX "ExecutionWindow_logicalRunId_status_leaseExpiresAt_idx" ON "ExecutionWindow"("logicalRunId", "status", "leaseExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "ExecutionWindow_logicalRunId_stage_attempt_seq_key" ON "ExecutionWindow"("logicalRunId", "stage", "attempt", "seq");

-- CreateIndex
CREATE INDEX "ExecutionAttempt_logicalRunId_status_leaseExpiresAt_idx" ON "ExecutionAttempt"("logicalRunId", "status", "leaseExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "ExecutionAttempt_logicalRunId_stage_attempt_key" ON "ExecutionAttempt"("logicalRunId", "stage", "attempt");

-- CreateIndex
CREATE INDEX "IdempotencyRecord_ownerId_expiresAt_idx" ON "IdempotencyRecord"("ownerId", "expiresAt");

-- CreateIndex
CREATE INDEX "IdempotencyRecord_status_leaseExpiresAt_idx" ON "IdempotencyRecord"("status", "leaseExpiresAt");

-- CreateIndex
CREATE INDEX "Plan_shortlistRunId_idx" ON "Plan"("shortlistRunId");

-- AddForeignKey
ALTER TABLE "Plan" ADD CONSTRAINT "Plan_shortlistRunId_fkey" FOREIGN KEY ("shortlistRunId") REFERENCES "CandidateShortlist"("runId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CandidateShortlist" ADD CONSTRAINT "CandidateShortlist_runId_fkey" FOREIGN KEY ("runId") REFERENCES "PlanningRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CandidateShortlist" ADD CONSTRAINT "CandidateShortlist_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CandidateShortlist" ADD CONSTRAINT "CandidateShortlist_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CandidateItem" ADD CONSTRAINT "CandidateItem_shortlistId_fkey" FOREIGN KEY ("shortlistId") REFERENCES "CandidateShortlist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CandidateItem" ADD CONSTRAINT "CandidateItem_placeId_fkey" FOREIGN KEY ("placeId") REFERENCES "Place"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetAccount" ADD CONSTRAINT "BudgetAccount_logicalRunId_run_fkey" FOREIGN KEY ("logicalRunId") REFERENCES "PlanningRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetAccount" ADD CONSTRAINT "BudgetAccount_logicalRunId_shortlist_fkey" FOREIGN KEY ("logicalRunId") REFERENCES "CandidateShortlist"("runId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetReservation" ADD CONSTRAINT "BudgetReservation_logicalRunId_fkey" FOREIGN KEY ("logicalRunId") REFERENCES "BudgetAccount"("logicalRunId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExecutionWindow" ADD CONSTRAINT "ExecutionWindow_logicalRunId_fkey" FOREIGN KEY ("logicalRunId") REFERENCES "BudgetAccount"("logicalRunId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExecutionAttempt" ADD CONSTRAINT "ExecutionAttempt_logicalRunId_run_fkey" FOREIGN KEY ("logicalRunId") REFERENCES "PlanningRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExecutionAttempt" ADD CONSTRAINT "ExecutionAttempt_logicalRunId_account_fkey" FOREIGN KEY ("logicalRunId") REFERENCES "BudgetAccount"("logicalRunId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdempotencyRecord" ADD CONSTRAINT "IdempotencyRecord_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdempotencyRecord" ADD CONSTRAINT "IdempotencyRecord_runId_fkey" FOREIGN KEY ("runId") REFERENCES "CandidateShortlist"("runId") ON DELETE SET NULL ON UPDATE CASCADE;
