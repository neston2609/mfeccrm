import 'reflect-metadata';
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { WorkflowRuntime } from './workflow.runtime';
import { PrismaClient } from '@prisma/client';

// Durable DB-backed queue heartbeat/lease recovery foundation. Workflow steps are
// executed only from immutable published graph versions; unsafe writes are not enabled.
const db = new PrismaClient();
async function run() {
  await db.$connect();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const workflowRuntime = app.get(WorkflowRuntime);
  console.log('MFEC CRM worker started; persistent queue polling enabled.');
  let polling = false;
  let shuttingDown = false;
  const reclaim = async () => {
    if (polling) return;
    polling = true;
    try {
    const now = new Date();
    await db.backgroundJob.updateMany({ where: { status: 'RUNNING', leaseUntil: { lt: now } }, data: { status: 'QUEUED', leaseUntil: null } });
    const jobs = await db.backgroundJob.findMany({ where: { status: 'QUEUED', runAt: { lte: now } }, orderBy: { runAt: 'asc' }, take: 10 });
    for (const job of jobs) {
      const leaseUntil = new Date(Date.now() + 60_000);
      const claimed = await db.backgroundJob.updateMany({ where: { id: job.id, status: 'QUEUED' }, data: { status: 'RUNNING', leaseUntil, attempts: { increment: 1 } } });
      if (!claimed.count) continue;
      try {
        if (job.type === 'WORKFLOW_STEP') {
          await workflowRuntime.executeNext(String((job.payload as any).instanceId));
          const instance = await db.workflowInstance.findUnique({ where: { id: String((job.payload as any).instanceId) }, select: { status: true } });
          await db.backgroundJob.update({ where: { id: job.id }, data: { status: instance?.status === 'FAILED' ? 'FAILED' : 'COMPLETED', lastError: instance?.status === 'FAILED' ? 'Workflow execution failed; inspect instance for details.' : null, leaseUntil: null } });
        } else {
          // Unknown job types are preserved for operator diagnosis; no implicit success.
          await db.backgroundJob.update({ where: { id: job.id }, data: { status: 'FAILED', lastError: `No registered handler for job type ${job.type}`, leaseUntil: null } });
        }
      } catch (error) {
        await db.backgroundJob.update({ where: { id: job.id }, data: { status: 'QUEUED', lastError: error instanceof Error ? error.message.slice(0, 500) : 'Worker error', leaseUntil: null } });
      }
    }
    } finally { polling = false; }
  };
  await reclaim();
  const pollTimer = setInterval(() => void reclaim().catch(error => console.error('Worker poll failed', error instanceof Error ? error.message : 'unknown')), 3000);
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(pollTimer);
    while (polling) await new Promise(resolve => setTimeout(resolve, 100));
    await app.close();
    await db.$disconnect();
  };
  process.on('SIGINT', () => { void shutdown(); });
  process.on('SIGTERM', () => { void shutdown(); });
}
void run().catch(error => { console.error('Worker startup failed', error); process.exitCode = 1; });
