-- Persisted planning request identity.
--
-- PA#5 criterion 4 compares one planning request in two modes, and Phase 3.2
-- showed that the API stored whatever `mode` a caller sent with a draft: a
-- request opened as `manual` could be created as an `agent` plan, because
-- nothing recorded which request ids the server had actually minted.
--
-- `PlanningRequest` is that record: one row per request the open endpoint
-- answered, with the mode the server recorded and the user who opened it.
-- Draft creation now verifies a submitted id against it and takes the mode
-- from the row, so a client can only echo the truth.
--
-- `Plan.requestId` gains a unique index: one request backs at most one plan,
-- which makes a double binding a database error instead of a race. PostgreSQL
-- allows many NULLs in a unique index, so every unmeasured (legacy) plan keeps
-- working unchanged.
--
-- Additive only: no existing column is altered or dropped.

-- CreateTable
CREATE TABLE "PlanningRequest" (
    "id" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlanningRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PlanningRequest_ownerId_idx" ON "PlanningRequest"("ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "Plan_requestId_key" ON "Plan"("requestId");

-- AddForeignKey
ALTER TABLE "PlanningRequest" ADD CONSTRAINT "PlanningRequest_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
