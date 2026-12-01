-- AlterTable
ALTER TABLE "WorkflowVersion" ADD COLUMN "publishedAt" DATETIME;
ALTER TABLE "WorkflowVersion" ADD COLUMN "publishedById" TEXT;
