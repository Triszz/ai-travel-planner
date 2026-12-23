-- Explicit per-plan draft edit grants (M5-B Option B).
--
-- The Product Owner approved owner-controlled sharing of one draft with
-- selected active members of that draft's group. One row records that owner
-- decision for exactly one plan and one member. The pair is the primary key,
-- so a repeated grant is idempotent and cannot create a duplicate.
--
-- Membership is deliberately NOT copied here: the service re-reads the
-- GroupMember row on every draft read and write, so leaving the group removes
-- access even if an old grant row remains. Revocation deletes the row.
--
-- No name, email or secret is stored. Display names come from the existing
-- User row when the owner lists editors.
--
-- Additive only: no existing table or column is altered or dropped. A plan
-- with no row here stays private, which is the default M5-B behavior.

-- CreateTable
CREATE TABLE "PlanEditor" (
    "planId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlanEditor_pkey" PRIMARY KEY ("planId","userId")
);

-- CreateIndex
CREATE INDEX "PlanEditor_userId_idx" ON "PlanEditor"("userId");

-- AddForeignKey
ALTER TABLE "PlanEditor" ADD CONSTRAINT "PlanEditor_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanEditor" ADD CONSTRAINT "PlanEditor_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
