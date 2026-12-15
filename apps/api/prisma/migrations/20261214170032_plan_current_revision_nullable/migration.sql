-- DropForeignKey
ALTER TABLE "Plan" DROP CONSTRAINT "Plan_currentRevisionId_fkey";

-- AlterTable
ALTER TABLE "Plan" ALTER COLUMN "currentRevisionId" DROP NOT NULL;

-- AddForeignKey
ALTER TABLE "Plan" ADD CONSTRAINT "Plan_currentRevisionId_fkey" FOREIGN KEY ("currentRevisionId") REFERENCES "PlanRevision"("id") ON DELETE SET NULL ON UPDATE CASCADE;
