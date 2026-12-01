import { WorkflowRuntime } from './workflow.runtime';

describe('WorkflowRuntime durable task wait', () => {
  const graph = {
    nodes: [
      { id: 'start', type: 'Start', position: { x: 0, y: 0 } },
      { id: 'wait', type: 'WaitForTaskCompletion', position: { x: 100, y: 0 }, config: {} },
      { id: 'end', type: 'End', position: { x: 200, y: 0 } },
    ],
    edges: [
      { id: 'start-wait', source: 'start', target: 'wait' },
      { id: 'wait-end', source: 'wait', target: 'end' },
    ],
  };
  const instance: any = {
    id: 'instance-1', versionId: 'version-1', ticketId: null, status: 'QUEUED', currentNodeId: null,
    variables: { lastTaskId: 'task-1' }, version: { graph },
  };
  const steps = new Map<string, any>();
  const task: any = { id: 'task-1', status: 'OPEN', result: null };
  let approval: any = null;
  const db: any = {
    workflowInstance: {
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (where.status?.notIn?.includes(instance.status)) return { count: 0 };
        if (where.OR && instance.leaseUntil && instance.leaseUntil >= where.OR[1].leaseUntil.lt) return { count: 0 };
        Object.assign(instance, data);
        return { count: 1 };
      }),
      findUnique: jest.fn(async () => instance),
      update: jest.fn(async ({ data }: any) => { for (const [key, value] of Object.entries(data)) if (value !== undefined) (instance as any)[key] = value; return instance; }),
    },
    workflowExecutionStep: {
      count: jest.fn(async () => steps.size),
      findUnique: jest.fn(async ({ where }: any) => steps.get(where.instanceId_nodeId.nodeId) || null),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        const id = where.instanceId_nodeId.nodeId;
        const row = steps.get(id) || { ...create };
        Object.assign(row, update);
        steps.set(id, row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = steps.get(where.instanceId_nodeId.nodeId);
        Object.assign(row, data);
        return row;
      }),
    },
    task: { findUnique: jest.fn(async () => task) },
    ticket: { findUniqueOrThrow: jest.fn(async () => ({ id: 'ticket-1', number: 'SR-1', type: 'CASE', status: 'IN_PROGRESS', subject: 'Review', priority: 'NORMAL', serviceRequest: null })) },
    approvalTask: {
      findFirst: jest.fn(async ({ where }: any) => where.status === 'PENDING' ? (approval?.status === 'PENDING' && approval.nodeId === where.nodeId ? approval : null) : (approval && approval.nodeId === where.nodeId && ['APPROVED','REJECTED','RETURNED'].includes(approval.status) ? approval : null)),
      create: jest.fn(async ({ data }: any) => { approval = { id: 'approval-1', ...data }; return approval; }),
    },
    backgroundJob: { create: jest.fn(async () => ({})) },
    $transaction: jest.fn(async (callback: any) => callback(db)),
  };
  const runtime = new WorkflowRuntime(db);

  beforeEach(() => {
    jest.clearAllMocks();
    steps.clear();
    Object.assign(instance, { status: 'QUEUED', currentNodeId: null, leaseUntil: null, variables: { lastTaskId: 'task-1' } });
    Object.assign(task, { status: 'OPEN', result: null });
    approval = null;
  });

  it('pauses on an open task and resumes from that wait after completion', async () => {
    await runtime.executeNext(instance.id);
    await runtime.executeNext(instance.id);
    expect(instance.status).toBe('WAITING_TASK');
    expect(instance.currentNodeId).toBe('wait');

    Object.assign(task, { status: 'COMPLETED', result: { outcome: 'done' } });
    Object.assign(instance, { status: 'RUNNING' }); // task completion service enqueues a job and moves the instance back to RUNNING
    await runtime.executeNext(instance.id);
    expect(instance.currentNodeId).toBe('end');
    await runtime.executeNext(instance.id);

    expect(instance.status).toBe('COMPLETED');
    expect(instance.variables.lastTaskResult).toEqual({ outcome: 'done' });
    expect(db.backgroundJob.create).toHaveBeenCalled();
  });

  it('pauses for a human approval and follows the result after resume', async () => {
    instance.version.graph = {
      nodes: [
        { id: 'start', type: 'Start', position: { x: 0, y: 0 } },
        { id: 'approval', type: 'WaitForApproval', position: { x: 100, y: 0 }, config: { assignedRole: 'SUPERVISOR' } },
        { id: 'approved', type: 'End', position: { x: 220, y: 0 } },
        { id: 'rejected', type: 'End', position: { x: 220, y: 100 } },
        { id: 'returned', type: 'End', position: { x: 220, y: 200 } },
      ],
      edges: [{ id: 'start-approval', source: 'start', target: 'approval' }, { id: 'approval-approved', source: 'approval', target: 'approved', sourceHandle: 'approved' }, { id: 'approval-rejected', source: 'approval', target: 'rejected', sourceHandle: 'rejected' }, { id: 'approval-returned', source: 'approval', target: 'returned', sourceHandle: 'returned' }],
    };
    instance.ticketId = 'ticket-1';
    await runtime.executeNext(instance.id);
    await runtime.executeNext(instance.id);
    expect(instance.status).toBe('WAITING_APPROVAL');
    expect(approval.status).toBe('PENDING');

    Object.assign(approval, { status: 'APPROVED', decision: 'APPROVED', comment: 'Reviewed', nodeId: 'approval' });
    Object.assign(instance, { status: 'RUNNING' }); // approval decision handler records outcome and enqueues a resume job
    await runtime.executeNext(instance.id);
    expect(instance.currentNodeId).toBe('approved');
    expect(instance.variables.approvalDecision).toBe('APPROVED');
    await runtime.executeNext(instance.id);
    expect(instance.status).toBe('COMPLETED');
  });
});
