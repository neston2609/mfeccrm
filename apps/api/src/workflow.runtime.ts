import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DatabaseService } from './database.service';

type WorkflowNode = { id: string; type: string; data?: Record<string, any>; config?: Record<string, any> };
const valueAt = (obj: any, path: string) => path.split('.').filter(Boolean).reduce((value, key) => value == null ? undefined : value[key], obj);

@Injectable()
export class WorkflowRuntime {
  private readonly logger = new Logger(WorkflowRuntime.name);
  constructor(private readonly db: DatabaseService) {}

  async executeNext(instanceId: string) {
    const now = new Date();
    const claimed = await this.db.workflowInstance.updateMany({ where: { id: instanceId, status: { notIn: ['COMPLETED','CANCELLED','FAILED','WAITING_APPROVAL','WAITING_TASK','WAITING_TIMER'] }, OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] }, data: { leaseUntil: new Date(now.getTime() + 30_000) } });
    if (!claimed.count) return;
    try { await this.executeClaimed(instanceId); }
    finally { await this.db.workflowInstance.updateMany({ where: { id: instanceId, leaseUntil: { gt: new Date() } }, data: { leaseUntil: null } }); }
  }

  private async executeClaimed(instanceId: string) {
    const instance = await this.db.workflowInstance.findUnique({ where: { id: instanceId }, include: { version: true } });
    if (!instance || ['COMPLETED','CANCELLED','FAILED','WAITING_APPROVAL','WAITING_TASK','WAITING_TIMER'].includes(instance.status)) return;
    const graph = instance.version.graph as any;
    const nodes = graph.nodes as WorkflowNode[];
    const currentId = instance.currentNodeId || nodes.find(node => node.type === 'Start')?.id;
    if (!currentId) { await this.fail(instanceId, 'Workflow has no Start node'); return; }
    let node = nodes.find(item => item.id === currentId);
    if (!node) { await this.fail(instanceId, `Node ${currentId} does not exist`); return; }
    if (node.type !== 'Start' && node.type !== 'End' && node.type !== 'IfThenElse' && node.type !== 'Switch') {
      const priorStatus = await this.db.workflowExecutionStep.findUnique({ where: { instanceId_nodeId: { instanceId, nodeId: node.id } } });
      if (priorStatus?.status === 'COMPLETED') {
        const continuation = this.next(graph.edges, node.id, (priorStatus.output as any)?.branch);
        if (!continuation) { await this.fail(instanceId, `Completed node ${node.id} has no continuation`); return; }
        await this.db.workflowInstance.update({ where: { id: instanceId }, data: { currentNodeId: continuation, status: 'RUNNING' } });
        await this.db.backgroundJob.create({ data: { type: 'WORKFLOW_STEP', payload: { instanceId } } });
        return;
      }
    }
    const count = await this.db.workflowExecutionStep.count({ where: { instanceId } });
    if (count >= 200) { await this.fail(instanceId, 'Workflow exceeded 200 node executions'); return; }
    const variables = (instance.variables || {}) as Record<string, any>;
    const config = node.config || node.data || {};
    let outcome: 'CONTINUE'|'WAIT'|'END' = 'CONTINUE';
    let output: any = {};
    let branch: string | undefined;
    try {
      await this.db.$transaction(async tx => {
        await tx.workflowExecutionStep.upsert({ where: { instanceId_nodeId: { instanceId, nodeId: node.id } }, create: { instanceId, nodeId: node.id, status: 'RUNNING', input: { variables } }, update: { status: 'RUNNING', input: { variables }, error: null } });
        switch (node.type) {
          case 'Start': output = { started: true }; break;
          case 'SetWorkflowVariable': {
            if (!config.key) throw new Error('SetWorkflowVariable requires key');
            variables[config.key] = config.value;
            output = { key: config.key, value: config.value };
            await tx.workflowInstance.update({ where: { id: instanceId }, data: { variables: variables as any } });
            break;
          }
          case 'IfThenElse': {
            const left = valueAt({ ...variables, ticket: instance.ticketId ? { id: instance.ticketId } : undefined }, String(config.path || ''));
            const right = config.value;
            const op = config.operator || 'eq';
            let yes = false;
            if (op === 'eq') yes = left === right;
            else if (op === 'neq') yes = left !== right;
            else if (op === 'exists') yes = left !== undefined && left !== null;
            else if (op === 'contains') yes = Array.isArray(left) ? left.includes(right) : String(left ?? '').includes(String(right ?? ''));
            else if (op === 'gt') yes = Number(left) > Number(right);
            else if (op === 'gte') yes = Number(left) >= Number(right);
            else if (op === 'lt') yes = Number(left) < Number(right);
            else if (op === 'lte') yes = Number(left) <= Number(right);
            else throw new Error(`Unsupported safe comparison operator ${op}`);
            branch = yes ? 'true' : 'false'; output = { branch, left };
            break;
          }
          case 'Switch': {
            const actual = valueAt(variables, String(config.path || ''));
            branch = String(actual); output = { branch, value: actual }; break;
          }
          case 'SetTicketStatus': {
            if (!instance.ticketId) throw new Error('SetTicketStatus requires a ticket-bound workflow');
            const status = String(config.status || '').toUpperCase();
            const ticket = await tx.ticket.findUniqueOrThrow({ where: { id: instance.ticketId } });
            if (ticket.type === 'SERVICE_REQUEST' && ['APPROVED','REJECTED','RETURNED_FOR_CORRECTION'].includes(status)) throw new Error('Workflow cannot fabricate human approval decisions');
            const allowed: Record<string, Record<string, string[]>> = {
              INTERACTION: { OPEN:['IN_PROGRESS','COMPLETED'], IN_PROGRESS:['COMPLETED'] },
              CASE: { NEW:['ASSIGNED','IN_PROGRESS','CANCELLED'], ASSIGNED:['IN_PROGRESS','ESCALATED','CANCELLED'], IN_PROGRESS:['PENDING_CUSTOMER','PENDING_INTERNAL_TEAM','PENDING_EXTERNAL_SYSTEM','ESCALATED','RESOLVED','CANCELLED'], PENDING_CUSTOMER:['IN_PROGRESS','ESCALATED'], PENDING_INTERNAL_TEAM:['IN_PROGRESS','ESCALATED'], PENDING_EXTERNAL_SYSTEM:['IN_PROGRESS','ESCALATED'], ESCALATED:['IN_PROGRESS','RESOLVED'], RESOLVED:['CLOSED','REOPENED'], REOPENED:['ASSIGNED','IN_PROGRESS'], CLOSED:['REOPENED'] },
              SERVICE_REQUEST: { DRAFT:['SUBMITTED','CANCELLED'], SUBMITTED:['PENDING_VALIDATION','PENDING_APPROVAL','RETURNED_FOR_CORRECTION','CANCELLED'], PENDING_VALIDATION:['PENDING_APPROVAL','RETURNED_FOR_CORRECTION','REJECTED','CANCELLED'], PENDING_APPROVAL:['CANCELLED'], APPROVED:['IN_FULFILLMENT','CANCELLED'], IN_FULFILLMENT:['PENDING_CUSTOMER','PENDING_BANKING_SYSTEM','FAILED','REQUIRES_RECONCILIATION','COMPLETED'], PENDING_CUSTOMER:['IN_FULFILLMENT','CANCELLED'], PENDING_BANKING_SYSTEM:['IN_FULFILLMENT','COMPLETED','FAILED','REQUIRES_RECONCILIATION'], FAILED:['IN_FULFILLMENT','REQUIRES_RECONCILIATION'], REQUIRES_RECONCILIATION:['IN_FULFILLMENT','COMPLETED','FAILED'], COMPLETED:['CLOSED'], REJECTED:['CLOSED'] },
            };
            if (!allowed[ticket.type]?.[ticket.status]?.includes(status)) throw new Error(`Invalid workflow ticket transition ${ticket.status} -> ${status}`);
            const updated = await tx.ticket.updateMany({ where: { id: ticket.id, status: ticket.status }, data: { status } });
            if (!updated.count) throw new Error('Ticket changed concurrently; workflow status transition was not applied');
            await tx.ticketActivity.create({ data: { ticketId: ticket.id, actorId: 'WORKFLOW', action: 'WORKFLOW_STATUS_CHANGED', details: { from: ticket.status, to: status, instanceId } } });
            output = { status }; break;
          }
          case 'AddActivityLog': {
            if (instance.ticketId) await tx.ticketActivity.create({ data: { ticketId: instance.ticketId, actorId: 'WORKFLOW', action: String(config.action || 'WORKFLOW_ACTIVITY'), details: { message: String(config.message || ''), instanceId } } });
            output = { logged: Boolean(instance.ticketId) }; break;
          }
          case 'AssignTeam': {
            if (!instance.ticketId || !config.team) throw new Error('AssignTeam requires a ticket and team');
            await tx.ticketAssignment.create({ data: { ticketId: instance.ticketId, team: String(config.team), assignedBy: 'WORKFLOW' } });
            output = { team: String(config.team) }; break;
          }
          case 'CreateTask': {
            const taskIds = variables.workflowTaskIds && typeof variables.workflowTaskIds === 'object' ? variables.workflowTaskIds : {};
            const existingTaskId = taskIds[node.id];
            const existingTask = existingTaskId ? await tx.task.findUnique({ where: { id: String(existingTaskId) } }) : null;
            const task = existingTask || await tx.task.create({ data: { number: `TASK-${new Date().getUTCFullYear()}-${createHash('sha256').update(`${instanceId}:${node.id}`).digest('hex').slice(0,16)}`, title: String(config.title || 'Workflow task'), description: config.description ? String(config.description) : null, assignedRole: config.assignedRole, instanceId, ticketId: instance.ticketId } });
            variables.workflowTaskIds = { ...taskIds, [node.id]: task.id };
            variables.lastTaskId = task.id;
            await tx.workflowInstance.update({ where: { id: instanceId }, data: { variables: variables as any } });
            output = { taskId: task.id, number: task.number }; break;
          }
          case 'WaitForTaskCompletion': {
            const taskId = variables.waitTaskId || config.taskId || variables.lastTaskId;
            const task = taskId ? await tx.task.findUnique({ where: { id: String(taskId) } }) : null;
            if (!task) throw new Error(`Task ${String(taskId || '(missing)')} was not found`);
            if (task.status !== 'COMPLETED') { variables.waitTaskId = taskId; outcome = 'WAIT'; await tx.workflowInstance.update({ where: { id: instanceId }, data: { variables: variables as any, status: 'WAITING_TASK' } }); output = { taskId, waiting: true }; }
            else { delete variables.waitTaskId; variables.lastTaskResult = task.result; await tx.workflowInstance.update({ where: { id: instanceId }, data: { variables: variables as any } }); output = { taskId, result: task.result }; }
            break;
          }
          case 'WaitForApproval': {
            if (!instance.ticketId) throw new Error('WaitForApproval currently requires a ticket-bound workflow');
            if (node.data?.config?.applyTicketDecision === true) throw new Error('Automatic ticket approval outcome mapping is disabled; reviewer decision is recorded, but an authorized operator must apply ticket status');
            const priorPending = await tx.approvalTask.findFirst({ where: { instanceId, nodeId: node.id, status: 'PENDING' } });
            const approval = await tx.approvalTask.findFirst({ where: { instanceId, nodeId: node.id, status: { in: ['APPROVED','REJECTED','RETURNED'] } }, orderBy: { createdAt: 'desc' } });
            if (!approval) {
              if (priorPending) { outcome = 'WAIT'; await tx.workflowInstance.update({ where: { id: instanceId }, data: { status: 'WAITING_APPROVAL', currentNodeId: node.id } }); output = { waiting: true, approvalId: priorPending.id }; break; }
              const ticket = await tx.ticket.findUniqueOrThrow({ where: { id: instance.ticketId }, include: { serviceRequest: true } });
              if (ticket.type === 'SERVICE_REQUEST' && ticket.status !== 'PENDING_APPROVAL') throw new Error('Service request must be in PENDING_APPROVAL before human approval is queued');
              const snapshot = { number: ticket.number, subject: ticket.subject, priority: ticket.priority, service: ticket.serviceRequest?.serviceCode, requestData: ticket.serviceRequest?.requestData };
              const snapshotHash = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
              await tx.approvalTask.create({ data: { instanceId, nodeId: node.id, ticketId: instance.ticketId, status: 'PENDING', snapshot, snapshotHash, assignedRole: String(config.assignedRole || 'SUPERVISOR') } });
              outcome = 'WAIT'; await tx.workflowInstance.update({ where: { id: instanceId }, data: { status: 'WAITING_APPROVAL' } }); output = { waiting: true, assignedRole: config.assignedRole || 'SUPERVISOR' };
            } else { branch = approval.decision?.toLowerCase(); output = { decision: approval.decision, comment: approval.comment }; variables.approvalDecision = approval.decision; await tx.workflowInstance.update({ where: { id: instanceId }, data: { variables: variables as any } }); }
            break;
          }
          case 'ManualReview': {
            const reviewTaskIds = variables.manualReviewTaskIds && typeof variables.manualReviewTaskIds === 'object' ? variables.manualReviewTaskIds : {};
            const existingTaskId = reviewTaskIds[node.id];
            const existingTask = existingTaskId ? await tx.task.findUnique({ where: { id: String(existingTaskId) } }) : null;
            if (existingTask?.status === 'COMPLETED') { output = { taskId: existingTask.id, result: existingTask.result }; }
            else {
              const task = existingTask || await tx.task.create({ data: { number: `TASK-${new Date().getUTCFullYear()}-${createHash('sha256').update(`${instanceId}:${node.id}`).digest('hex').slice(0,16)}`, title: String(config.title || 'Manual review'), description: String(config.description || ''), assignedRole: String(config.assignedRole || 'FULFILLMENT_OFFICER'), instanceId, ticketId: instance.ticketId } });
              outcome = 'WAIT'; await tx.workflowInstance.update({ where: { id: instanceId }, data: { status: 'WAITING_TASK', variables: { ...variables, manualReviewTaskIds: { ...reviewTaskIds, [node.id]: task.id } } as any } }); output = { taskId: task.id, waiting: true };
            }
            break;
          }
          case 'End': output = { ended: true }; outcome = 'END'; break;
          case 'ErrorHandler': throw new Error(String(config.message || 'Workflow entered configured error handler'));
          default: throw new Error(`No safe runtime handler for node type ${node.type}`);
        }
        const next = outcome === 'CONTINUE' ? this.next(graph.edges, node.id, branch) : null;
        await tx.workflowExecutionStep.update({ where: { instanceId_nodeId: { instanceId, nodeId: node.id } }, data: { status: outcome === 'WAIT' ? 'WAITING' : 'COMPLETED', output, endedAt: new Date() } });
        await tx.workflowInstance.update({ where: { id: instanceId }, data: { currentNodeId: outcome === 'END' ? null : next || node.id, status: outcome === 'END' ? 'COMPLETED' : outcome === 'WAIT' ? undefined : 'RUNNING', updatedAt: new Date() } });
        if (next && outcome === 'CONTINUE') await tx.backgroundJob.create({ data: { type: 'WORKFLOW_STEP', payload: { instanceId } } });
        if (outcome === 'CONTINUE' && !next) throw new Error(`Node ${node.id} has no outgoing edge`);
      });
    } catch (error) {
      await this.db.workflowExecutionStep.upsert({ where: { instanceId_nodeId: { instanceId, nodeId: node.id } }, create: { instanceId, nodeId: node.id, status: 'FAILED', error: error instanceof Error ? error.message.slice(0, 500) : 'Node error', endedAt: new Date() }, update: { status: 'FAILED', error: error instanceof Error ? error.message.slice(0, 500) : 'Node error', endedAt: new Date() } });
      await this.fail(instanceId, error instanceof Error ? error.message : 'Workflow node failed');
    }
  }

  private next(edges: any[], source: string, branch?: string) {
    const outgoing = edges.filter(edge => edge.source === source);
    return (branch ? outgoing.find(edge => edge.sourceHandle === branch || edge.sourcePort === branch || edge.label === branch) : undefined)?.target || outgoing.find(edge => !edge.sourceHandle && !edge.sourcePort && !edge.label)?.target || (outgoing.length === 1 ? outgoing[0].target : undefined);
  }
  private async fail(id: string, message: string) { this.logger.error(`Workflow ${id} failed: ${message}`); await this.db.workflowInstance.update({ where: { id }, data: { status: 'FAILED', error: message.slice(0,500) } }); }
}
