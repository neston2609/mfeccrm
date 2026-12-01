-- AlterTable
ALTER TABLE "WorkflowInstance" ADD COLUMN "currentNodeId" TEXT;
ALTER TABLE "WorkflowInstance" ADD COLUMN "error" TEXT;

-- CreateTable
CREATE TABLE "Task" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "number" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "assignedRole" TEXT,
    "assignedUserId" TEXT,
    "dueAt" DATETIME,
    "result" JSONB,
    "instanceId" TEXT,
    "ticketId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" DATETIME,
    CONSTRAINT "Task_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "WorkflowInstance" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "Task_number_key" ON "Task"("number");

-- CreateIndex
CREATE INDEX "Task_status_assignedRole_dueAt_idx" ON "Task"("status", "assignedRole", "dueAt");
