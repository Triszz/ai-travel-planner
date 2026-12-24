-- Problem reports on places.
--
-- PA#5 scope part S8 ("report a problem"): a member can report a stop as
-- closed, wrongly priced, too far, or not a good fit. This table stores those
-- reports.
--
-- `runId` is the agent run a report was made from, and it is NULLABLE: a
-- member can report a place from its detail page with no run at all. It is a
-- plain string, not a foreign key, because a run is not a row in this database
-- - the run log is the evidence, and a report keeps the id so the line can be
-- found there. Inventing an id when there was no run would make an
-- uncorrelated report look correlated.
--
-- `dedupeKey` is the idempotency guarantee: the same member reporting the
-- same category on the same place in the same run collides on the unique index
-- instead of appending a duplicate.
--
-- No name or email of a member is stored: the reporter is a `userId` and the
-- place is a dataset id. The place's name is read by joining `Place`.
--
-- Additive only: no existing table or column is altered or dropped.

-- CreateTable
CREATE TABLE "ProblemReport" (
    "id" TEXT NOT NULL,
    "reporterId" TEXT NOT NULL,
    "placeId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "runId" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProblemReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProblemReport_dedupeKey_key" ON "ProblemReport"("dedupeKey");

-- CreateIndex
CREATE INDEX "ProblemReport_reporterId_createdAt_idx" ON "ProblemReport"("reporterId", "createdAt");

-- CreateIndex
CREATE INDEX "ProblemReport_placeId_createdAt_idx" ON "ProblemReport"("placeId", "createdAt");

-- CreateIndex
CREATE INDEX "ProblemReport_runId_idx" ON "ProblemReport"("runId");

-- AddForeignKey
ALTER TABLE "ProblemReport" ADD CONSTRAINT "ProblemReport_reporterId_fkey" FOREIGN KEY ("reporterId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProblemReport" ADD CONSTRAINT "ProblemReport_placeId_fkey" FOREIGN KEY ("placeId") REFERENCES "Place"("id") ON DELETE CASCADE ON UPDATE CASCADE;
