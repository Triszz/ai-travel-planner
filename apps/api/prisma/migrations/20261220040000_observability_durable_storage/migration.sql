-- Durable observability storage.
--
-- The deployed API runs on a host whose filesystem is ephemeral, so telemetry
-- and the alert history move into PostgreSQL. Nothing existing is altered or
-- dropped: four new tables only, all append-only except the lease.

-- CreateTable
CREATE TABLE "TelemetryEvent" (
    "id" TEXT NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL,
    "runId" TEXT,
    "eventName" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TelemetryEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AlertHistory" (
    "id" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "alertId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "transition" TEXT NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL,
    "payload" JSONB NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AlertHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ObservabilityLease" (
    "name" TEXT NOT NULL,
    "holder" TEXT NOT NULL,
    "acquiredAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ObservabilityLease_pkey" PRIMARY KEY ("name")
);

-- CreateTable
CREATE TABLE "ObservabilityEvaluation" (
    "id" TEXT NOT NULL,
    "evaluatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "sloState" TEXT NOT NULL,
    "measuredPercent" DOUBLE PRECISION,
    "eligible" INTEGER NOT NULL,
    "good" INTEGER NOT NULL,
    "transition" TEXT NOT NULL,
    "alertId" TEXT,
    "durationMs" INTEGER NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ObservabilityEvaluation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TelemetryEvent_timestamp_idx" ON "TelemetryEvent"("timestamp");

-- CreateIndex
CREATE INDEX "TelemetryEvent_runId_idx" ON "TelemetryEvent"("runId");

-- CreateIndex
CREATE UNIQUE INDEX "AlertHistory_dedupeKey_key" ON "AlertHistory"("dedupeKey");

-- CreateIndex
CREATE INDEX "AlertHistory_timestamp_idx" ON "AlertHistory"("timestamp");

-- CreateIndex
CREATE INDEX "AlertHistory_alertId_idx" ON "AlertHistory"("alertId");

-- CreateIndex
CREATE INDEX "ObservabilityEvaluation_evaluatedAt_idx" ON "ObservabilityEvaluation"("evaluatedAt");
