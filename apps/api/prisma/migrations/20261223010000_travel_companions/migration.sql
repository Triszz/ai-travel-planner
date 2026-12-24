-- Travel Companions (PA#5 S10): opt-in, block and report.
--
-- Three additive tables, no existing table or column altered or dropped.
--
-- Opt-in is the presence of a CompanionProfile row, not a boolean column: a
-- member who never opted in has no row, so "discoverable" can never be decided
-- by a stale flag, and opting out is a delete that takes effect immediately.
--
-- A block is keyed by the pair, so blocking twice is one row. Matching excludes
-- a pair in both directions, which is why the reverse direction is indexed too.
--
-- A report keeps its reporter and its subject; dedupeKey makes a repeated
-- identical report one row. No email, name or credential is copied here: names
-- are read from User when a list needs them.

-- CreateTable
CREATE TABLE "CompanionProfile" (
    "userId" TEXT NOT NULL,
    "optedInAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompanionProfile_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "CompanionBlock" (
    "blockerId" TEXT NOT NULL,
    "blockedId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompanionBlock_pkey" PRIMARY KEY ("blockerId","blockedId")
);

-- CreateTable
CREATE TABLE "CompanionReport" (
    "id" TEXT NOT NULL,
    "reporterId" TEXT NOT NULL,
    "reportedUserId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompanionReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CompanionBlock_blockedId_idx" ON "CompanionBlock"("blockedId");

-- CreateIndex
CREATE UNIQUE INDEX "CompanionReport_dedupeKey_key" ON "CompanionReport"("dedupeKey");

-- CreateIndex
CREATE INDEX "CompanionReport_reporterId_createdAt_idx" ON "CompanionReport"("reporterId", "createdAt");

-- CreateIndex
CREATE INDEX "CompanionReport_reportedUserId_createdAt_idx" ON "CompanionReport"("reportedUserId", "createdAt");

-- AddForeignKey
ALTER TABLE "CompanionProfile" ADD CONSTRAINT "CompanionProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanionBlock" ADD CONSTRAINT "CompanionBlock_blockerId_fkey" FOREIGN KEY ("blockerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanionBlock" ADD CONSTRAINT "CompanionBlock_blockedId_fkey" FOREIGN KEY ("blockedId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanionReport" ADD CONSTRAINT "CompanionReport_reporterId_fkey" FOREIGN KEY ("reporterId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanionReport" ADD CONSTRAINT "CompanionReport_reportedUserId_fkey" FOREIGN KEY ("reportedUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
