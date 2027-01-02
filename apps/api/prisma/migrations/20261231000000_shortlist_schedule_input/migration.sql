-- F5 Stage 2: what a confirmed shortlist needs to become a schedule.
--
-- Additive only. "planningInput" is the validated request the shortlist was
-- collected for; it is null for shortlists created before this migration.
-- "schedulePlanId" is the one plan Stage 2 generated.

ALTER TABLE "CandidateShortlist" ADD COLUMN "planningInput" JSONB;
ALTER TABLE "CandidateShortlist" ADD COLUMN "schedulePlanId" TEXT;
