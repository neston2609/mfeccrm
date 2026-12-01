import { BadRequestException, ConflictException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DatabaseService } from './database.service';

const allowedTypes = new Set(['Start','End','SetWorkflowVariable','IfThenElse','Switch','SetTicketStatus','AddActivityLog','CreateTask','WaitForApproval','WaitForTaskCompletion','AssignTeam','ManualReview','ErrorHandler']);

@Injectable()
export class WorkflowService {
  constructor(private readonly db: DatabaseService) {}

  async list() { return this.db.workflowDefinition.findMany({ include: { versions: { orderBy: { version: 'desc' }, take: 5 } }, orderBy: { name: 'asc' } }); }
  async create(userId: string, input: { code: string; name: string; graph: any }) {
    if (JSON.stringify(input?.graph ?? {}).length > 500_000) throw new BadRequestException('Workflow graph exceeds the 500 KB limit');
    this.validateGraph(input.graph);
    const code = String(input.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g,'_');
    if (!code || code.length > 80 || !String(input.name || '').trim() || String(input.name).trim().length > 160) throw new BadRequestException('Workflow code (max 80) and name (1-160 characters) are required');
    const definition = await this.db.workflowDefinition.create({ data: { code, name: String(input.name).trim(), versions: { create: { version: 1, graph: input.graph as any, published: false, createdById: userId } } }, include: { versions: true } });
    const draft = definition.versions[0];
    await this.db.auditLog.create({ data: { actorId: userId, action: 'WORKFLOW_DRAFT_CREATED', resourceType: 'WorkflowDefinition', resourceId: definition.id, details: { versionId: draft.id, version: draft.version } } });
    return definition;
  }
  async saveDraft(userId: string, id: string, graph: any, expectedVersionId?: string) {
    if (JSON.stringify(graph).length > 500_000) throw new BadRequestException('Workflow graph exceeds the 500 KB limit');
    this.validateGraph(graph);
    const definition = await this.db.workflowDefinition.findUnique({ where: { id }, include: { versions: { orderBy: { version: 'desc' }, take: 1 } } });
    if (!definition) throw new NotFoundException('Workflow definition not found');
    const latest = definition.versions[0];
    if (expectedVersionId && latest?.id !== expectedVersionId) throw new ConflictException('Workflow draft changed since it was loaded; reload before saving');
    if (latest?.published) {
      const nextVersion = await this.db.workflowVersion.aggregate({ where: { definitionId: id }, _max: { version: true } });
      const created = await this.db.workflowVersion.create({ data: { definitionId: id, version: (nextVersion._max.version || 0) + 1, graph: graph as any, createdById: userId } });
      await this.db.auditLog.create({ data: { actorId: userId, action: 'WORKFLOW_DRAFT_CREATED', resourceType: 'WorkflowVersion', resourceId: created.id, details: { definitionId: id, version: created.version } } });
      return created;
    }
    if (!latest) throw new NotFoundException('Workflow draft not found');
    if (latest.createdById && latest.createdById !== userId && !(await this.isAdmin(userId))) throw new UnauthorizedException('Only the draft author or an administrator can update this workflow draft');
    const changed = await this.db.workflowVersion.updateMany({ where: { id: latest.id, published: false }, data: { graph: graph as any } });
    if (!changed.count) throw new ConflictException('Workflow version was published concurrently; create a new draft');
    const saved = await this.db.workflowVersion.findUniqueOrThrow({ where: { id: latest.id } });
    await this.db.auditLog.create({ data: { actorId: userId, action: 'WORKFLOW_DRAFT_UPDATED', resourceType: 'WorkflowVersion', resourceId: saved.id, details: { definitionId: id, version: saved.version, graphHash: this.snapshotHash(graph) } } });
    return saved;
  }
  async publish(userId: string, id: string, expectedVersionId?: string) {
    const definition = await this.db.workflowDefinition.findUnique({ where: { id }, include: { versions: { orderBy: { version: 'desc' }, take: 1 } } });
    const draft = definition?.versions[0];
    if (!definition || !draft) throw new NotFoundException('Workflow draft not found');
    if (expectedVersionId && draft.id !== expectedVersionId) throw new ConflictException('Workflow draft changed since it was loaded; reload before publishing');
    if (draft.published) return draft;
    if (draft.createdById === userId) throw new UnauthorizedException('Workflow maker cannot publish their own draft (maker-checker)');
    if (!(await this.isAdmin(userId)) && !(await this.isRole(userId, 'SUPERVISOR'))) throw new UnauthorizedException('Workflow publisher role required');
    this.validateGraph(draft.graph);
    return this.db.$transaction(async tx => {
      const claimed = await tx.workflowVersion.updateMany({ where: { id: draft.id, published: false }, data: { published: true, publishedAt: new Date(), publishedById: userId } });
      if (!claimed.count) throw new ConflictException('Workflow draft was published concurrently');
      await tx.workflowDefinition.updateMany({ where: { id }, data: { active: false } });
      await tx.workflowDefinition.update({ where: { id }, data: { active: true } });
      await tx.auditLog.create({ data: { actorId: userId, action: 'WORKFLOW_VERSION_PUBLISHED', resourceType: 'WorkflowVersion', resourceId: draft.id, details: { definitionId: id, version: draft.version } } });
      return tx.workflowVersion.findUniqueOrThrow({ where: { id: draft.id } });
    });
  }
  async cloneVersion(userId: string, id: string, name?: string) {
    const byVersion = await this.db.workflowVersion.findUnique({ where: { id } });
    const version = byVersion || (await this.db.workflowDefinition.findUnique({ where: { id }, include: { versions: { orderBy: { version: 'desc' }, take: 1 } } }))?.versions[0];
    if (!version) throw new NotFoundException('Workflow version not found');
    const sourceDefinition = await this.db.workflowDefinition.findUniqueOrThrow({ where: { id: version.definitionId } });
    const cloneName = String(name || `${sourceDefinition.name} copy`).trim();
    if (!cloneName || cloneName.length > 160) throw new BadRequestException('Workflow clone name must be 1-160 characters');
    const code = `${sourceDefinition.code}_COPY_${Date.now()}`;
    const definition = await this.db.workflowDefinition.create({ data: { code, name: cloneName, versions: { create: { version: 1, graph: version.graph as any, published: false, createdById: userId } } }, include: { versions: true } });
    await this.db.auditLog.create({ data: { actorId: userId, action: 'WORKFLOW_VERSION_CLONED', resourceType: 'WorkflowDefinition', resourceId: definition.id, details: { sourceVersionId: version.id } } });
    return definition;
  }
  async start(userId: string, id: string, variables: Record<string, unknown>, ticketId?: string) {
    if (JSON.stringify(variables ?? {}).length > 50_000) throw new BadRequestException('Workflow variables exceed the 50 KB limit');
    if (!variables || typeof variables !== 'object' || Array.isArray(variables)) throw new BadRequestException('Workflow variables must be a JSON object');
    const definition = await this.db.workflowDefinition.findUnique({ where: { id, active: true }, include: { versions: { where: { published: true }, orderBy: { version: 'desc' }, take: 1 } } });
    const version = definition?.versions[0];
    if (!version) throw new ConflictException('No published workflow version is available');
    if (ticketId) {
      const ticket = await this.db.ticket.findUnique({ where: { id: ticketId } });
      if (!ticket) throw new NotFoundException('Workflow ticket was not found');
      if (ticket.type === 'SERVICE_REQUEST' && ticket.status === 'PENDING_APPROVAL' && await this.db.approvalTask.findFirst({ where: { ticketId, status: 'PENDING' } })) throw new ConflictException('This service request already has a pending human approval');
    }
    const instance = await this.db.workflowInstance.create({ data: { versionId: version.id, ticketId, variables: variables as any, status: 'QUEUED' } });
    await this.db.backgroundJob.create({ data: { type: 'WORKFLOW_STEP', payload: { instanceId: instance.id } } });
    await this.db.auditLog.create({ data: { actorId: userId, action: 'WORKFLOW_STARTED', resourceType: 'WorkflowInstance', resourceId: instance.id, details: { definitionId: id, version: version.version, ticketId } } });
    return instance;
  }
  async instances() { return this.db.workflowInstance.findMany({ include: { version: { include: { definition: true } }, steps: { orderBy: { startedAt: 'asc' } } }, orderBy: { updatedAt: 'desc' }, take: 100 }); }
  private async isAdmin(userId: string) { const row = await this.db.userRole.findFirst({ where: { userId, role: { code: 'ADMIN' } } }); return Boolean(row); }
  private async isRole(userId: string, code: string) { const row = await this.db.userRole.findFirst({ where: { userId, role: { code } } }); return Boolean(row); }
  async tasks(user: { id: string; roles: string[] }) {
    if (user.roles.includes('ADMIN')) return this.db.task.findMany({ where: { status: 'OPEN' }, orderBy: { dueAt: 'asc' } });
    const scope: any[] = [{ assignedRole: null }, { assignedUserId: user.id }];
    if (user.roles.length) scope.push({ assignedRole: { in: user.roles } });
    return this.db.task.findMany({ where: { status: 'OPEN', OR: scope }, orderBy: { dueAt: 'asc' } });
  }
  async completeTask(user: { id: string; roles: string[] }, id: string, result: unknown) {
    if (JSON.stringify(result ?? null).length > 10000) throw new BadRequestException('Task result must be 10 KB or less');
    const task = await this.db.task.findUnique({ where: { id } });
    if (!task || task.status !== 'OPEN') throw new ConflictException('Task is not open');
    if (!user.roles.includes('ADMIN') && task.assignedRole && !user.roles.includes(task.assignedRole)) throw new UnauthorizedException(`Task requires role ${task.assignedRole}`);
    if (!user.roles.includes('ADMIN') && task.assignedUserId && task.assignedUserId !== user.id) throw new UnauthorizedException('Task is assigned to another user');
    return this.db.$transaction(async tx => {
      const claimed = await tx.task.updateMany({ where: { id, status: 'OPEN' }, data: { status: 'COMPLETED', result: result as any, completedAt: new Date() } });
      if (!claimed.count) throw new ConflictException('Task was completed by another operator');
      const completed = await tx.task.findUniqueOrThrow({ where: { id } });
      if (task.instanceId) {
        const resumed = await tx.workflowInstance.updateMany({ where: { id: task.instanceId, status: 'WAITING_TASK' }, data: { status: 'RUNNING' } });
        if (resumed.count) await tx.backgroundJob.create({ data: { type: 'WORKFLOW_STEP', payload: { instanceId: task.instanceId } } });
      }
      await tx.auditLog.create({ data: { actorId: user.id, action: 'WORKFLOW_TASK_COMPLETED', resourceType: 'Task', resourceId: id, details: { instanceId: task.instanceId } } });
      return completed;
    });
  }
  validateGraph(graph: any) {
    if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) throw new BadRequestException('Workflow graph must contain nodes and edges arrays');
    if (graph.nodes.length < 2 || graph.nodes.length > 100) throw new BadRequestException('Workflow must contain 2 to 100 nodes');
    if (graph.edges.length > 300) throw new BadRequestException('Workflow cannot contain more than 300 edges');
    const ids = new Set<string>();
    for (const node of graph.nodes) {
      if (!node.id || ids.has(node.id) || !allowedTypes.has(node.type)) throw new BadRequestException(`Invalid or unsupported workflow node: ${node.id || 'missing id'} (${node.type || 'missing type'})`);
      ids.add(node.id);
    }
    if (!graph.nodes.some((node: any) => node.type === 'Start') || !graph.nodes.some((node: any) => node.type === 'End')) throw new BadRequestException('Workflow requires at least one Start and End node');
    for (const edge of graph.edges) if (!ids.has(edge.source) || !ids.has(edge.target)) throw new BadRequestException('Workflow edge references a missing node');
    const starts = graph.nodes.filter((node: any) => node.type === 'Start');
    if (starts.length !== 1) throw new BadRequestException('Workflow must have exactly one Start node');
    if (graph.nodes.some((node: any) => node.position && (!Number.isFinite(Number(node.position.x)) || !Number.isFinite(Number(node.position.y)) || Math.abs(Number(node.position.x)) > 100_000 || Math.abs(Number(node.position.y)) > 100_000))) throw new BadRequestException('Workflow node canvas coordinates must be finite and bounded');
    const outgoing: Record<string, any[]> = {};
    for (const edge of graph.edges) (outgoing[edge.source] ||= []).push(edge);
    for (const node of graph.nodes) {
      if (node.config?.applyTicketDecision === true || node.data?.config?.applyTicketDecision === true) throw new BadRequestException('Workflow cannot automatically apply human approval decisions to ticket status');
      if (node.type !== 'End' && !outgoing[node.id]?.length) throw new BadRequestException(`Workflow node ${node.id} has no outgoing edge`);
      if (node.type === 'IfThenElse') {
        const handles = new Set((outgoing[node.id] || []).map((edge: any) => edge.sourceHandle || edge.sourcePort || edge.label));
        if (!handles.has('true') || !handles.has('false')) throw new BadRequestException(`IfThenElse node ${node.id} requires true and false outgoing handles`);
      }
      if (node.type === 'WaitForApproval' && (outgoing[node.id] || []).length > 1) {
        const handles = new Set((outgoing[node.id] || []).map((edge: any) => edge.sourceHandle || edge.sourcePort || edge.label));
        if (!['approved','rejected','returned'].every(handle => handles.has(handle))) throw new BadRequestException(`WaitForApproval node ${node.id} requires approved, rejected and returned outgoing handles when branching`);
      }
    }
    if (graph.edges.some((edge: any) => edge.source === edge.target)) throw new BadRequestException('Self-loop workflow edges are not supported');
    const visited = new Set<string>();
    const active = new Set<string>();
    const visit = (id: string) => {
      if (active.has(id)) throw new BadRequestException('Workflow cycles are not supported in this runtime');
      if (visited.has(id)) return;
      visited.add(id); active.add(id);
      for (const edge of outgoing[id] || []) visit(edge.target);
      active.delete(id);
    };
    visit(starts[0].id);
    if (visited.size !== graph.nodes.length) throw new BadRequestException('Every workflow node must be reachable from Start');
    if (!graph.nodes.some((node: any) => node.type === 'End' && visited.has(node.id))) throw new BadRequestException('Workflow must have a reachable End node');
    // Limit loops conservatively. Durable runtime has a per-instance node execution cap.
    if (graph.nodes.some((node: any) => node.type === 'RestApiAction' || node.type === 'BankingApiAction')) throw new BadRequestException('External and Banking actions are disabled until their operation registry and approval controls are configured');
    return { valid: true, nodes: graph.nodes.length, warnings: [] };
  }
  snapshotHash(payload: unknown) { return createHash('sha256').update(JSON.stringify(payload)).digest('hex'); }
}
