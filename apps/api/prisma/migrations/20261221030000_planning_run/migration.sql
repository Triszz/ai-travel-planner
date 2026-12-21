-- Run ownership, so a member can read the log of their own run.
--
-- A run id used to exist only in the synchronous response and the run log, so
-- nothing could answer "whose run is this?". A problem report keeps a run id to
-- point at its log, and its reporter must be able to read that log without
-- being an operator. Ownership therefore has to be a stored fact rather than a
-- guess from the request, and this table is that fact.
--
-- It stores no prompt, no draft and no model output: only the run id the
-- telemetry events already carry, the member who started it, and the group.
--
-- Additive only: no existing table or column is altered or dropped.

-- CreateTable
CREATE TABLE "PlanningRun" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "groupId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlanningRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PlanningRun_ownerId_createdAt_idx" ON "PlanningRun"("ownerId", "createdAt");

-- AddForeignKey
ALTER TABLE "PlanningRun" ADD CONSTRAINT "PlanningRun_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
