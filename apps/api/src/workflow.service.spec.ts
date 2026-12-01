import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { WorkflowService } from './workflow.service';

describe('WorkflowService graph validation and governance', () => {
  const graph = {
    nodes: [
      { id: 'start', type: 'Start', position: { x: 80, y: 100 } },
      { id: 'check', type: 'IfThenElse', position: { x: 240, y: 100 } },
      { id: 'yes', type: 'End', position: { x: 420, y: 40 } },
      { id: 'no', type: 'End', position: { x: 420, y: 160 } },
    ],
    edges: [
      { id: 's-c', source: 'start', target: 'check' },
      { id: 'c-y', source: 'check', target: 'yes', sourceHandle: 'true' },
      { id: 'c-n', source: 'check', target: 'no', sourceHandle: 'false' },
    ],
  };
  const db: any = { workflowDefinition: { findUnique: jest.fn() }, workflowVersion: { updateMany: jest.fn(), findUniqueOrThrow: jest.fn() }, userRole: { findFirst: jest.fn() }, $transaction: jest.fn(async (fn: any) => fn(db)) };
  const service = new WorkflowService(db);

  beforeEach(() => jest.clearAllMocks());

  it('accepts a well-formed branch graph', () => expect(service.validateGraph(graph).valid).toBe(true));
  it('requires explicit decision branches for approval nodes with multiple outcomes', () => {
    const approvalGraph = {
      nodes: [
        { id: 'start', type: 'Start', position: { x: 0, y: 0 } },
        { id: 'approval', type: 'WaitForApproval', position: { x: 100, y: 0 } },
        { id: 'approved', type: 'End', position: { x: 250, y: 0 } },
        { id: 'rejected', type: 'End', position: { x: 250, y: 100 } },
        { id: 'returned', type: 'End', position: { x: 250, y: 200 } },
      ],
      edges: [
        { id: 'start-a', source: 'start', target: 'approval' },
        { id: 'a-ap', source: 'approval', target: 'approved', sourceHandle: 'approved' },
        { id: 'a-rj', source: 'approval', target: 'rejected', sourceHandle: 'rejected' },
        { id: 'a-rt', source: 'approval', target: 'returned', sourceHandle: 'returned' },
      ],
    };
    expect(service.validateGraph(approvalGraph).valid).toBe(true);
    expect(() => service.validateGraph({ ...approvalGraph, edges: approvalGraph.edges.map((edge: any) => edge.id === 'a-rt' ? { ...edge, sourceHandle: 'other' } : edge) })).toThrow(BadRequestException);
  });
  it('rejects cycles and unreachable nodes', () => {
    expect(() => service.validateGraph({ ...graph, edges: [...graph.edges, { id: 'y-c', source: 'yes', target: 'check', sourceHandle: 'loop' }] })).toThrow(BadRequestException);
    expect(() => service.validateGraph({ ...graph, nodes: [...graph.nodes, { id: 'orphan', type: 'End', position: { x: 600, y: 160 } }] })).toThrow(BadRequestException);
  });
  it('rejects unscoped external actions', () => {
    const unsafe = { nodes: [...graph.nodes, { id: 'rest', type: 'RestApiAction', position: { x: 600, y: 40 } }], edges: [...graph.edges, { id: 'y-r', source: 'yes', target: 'rest' }, { id: 'r-e', source: 'rest', target: 'no' }] };
    expect(() => service.validateGraph(unsafe)).toThrow(BadRequestException);
  });
  it('enforces role/user ownership when completing a task', async () => {
    db.task = { findUnique: jest.fn().mockResolvedValue({ id: 'task', status: 'OPEN', assignedRole: 'SUPERVISOR', assignedUserId: null }) };
    await expect(service.completeTask({ id: 'agent', roles: ['AGENT'] }, 'task', {})).rejects.toBeInstanceOf(UnauthorizedException);
  });
  it('rejects maker publishing their own draft', async () => {
    db.workflowDefinition.findUnique.mockResolvedValue({ id: 'flow1', active: false, versions: [{ id: 'v1', version: 1, graph, published: false, createdById: 'maker' }] });
    db.userRole.findFirst.mockResolvedValue({});
    await expect(service.publish('maker', 'flow1')).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
