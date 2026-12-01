import React, { useCallback, useEffect, useState } from 'react';
import ReactFlow, { Background, Controls, Handle, MiniMap, Position, addEdge, applyEdgeChanges, applyNodeChanges, type Connection, type Edge, type Node, type NodeChange, type EdgeChange, type NodeProps } from 'reactflow';
import 'reactflow/dist/style.css';
import './workflow.css';

export type WorkflowGraph = { nodes: Node[]; edges: Edge[] };
const logicalTypes = new Set(['Start','End','SetWorkflowVariable','IfThenElse','Switch','SetTicketStatus','AddActivityLog','CreateTask','WaitForApproval','WaitForTaskCompletion','AssignTeam','ManualReview','ErrorHandler']);
const starter: WorkflowGraph = {
  nodes: [
    { id: 'start', type: 'workflow', position: { x: 80, y: 140 }, data: { label: 'Start', nodeType: 'Start', config: {} } },
    { id: 'set', type: 'workflow', position: { x: 320, y: 140 }, data: { label: 'Set workflow variable', nodeType: 'SetWorkflowVariable', config: { key: 'checked', value: true } } },
    { id: 'end', type: 'workflow', position: { x: 590, y: 140 }, data: { label: 'End', nodeType: 'End', config: {} } },
  ],
  edges: [{ id: 'e-start-set', source: 'start', target: 'set' }, { id: 'e-set-end', source: 'set', target: 'end' }],
};
function decodeGraph(graph: any): WorkflowGraph {
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) return starter;
  return { nodes: graph.nodes.map((node: any) => {
    const logical = node.data?.nodeType || node.type;
    const canonical = logicalTypes.has(logical);
    const config = node.config || (canonical ? {} : Object.fromEntries(Object.entries(node.data || {}).filter(([key]) => !['label','nodeType','config'].includes(key))));
    return { ...node, type: 'workflow', position: node.position || { x: 80, y: 100 }, data: { label: node.data?.label || logical, nodeType: logical, config } };
  }), edges: graph.edges };
}
function WorkflowNodeView({ data }: NodeProps<any>) {
  const start = data.nodeType === 'Start';
  const end = data.nodeType === 'End';
  return <div className={`workflow-node ${start || end ? 'terminal' : ''}`}>
    {!start && <Handle type="target" position={Position.Left}/>}
    <span>{data.label}</span>
    {data.nodeType === 'IfThenElse' ? <><Handle id="true" type="source" position={Position.Right} style={{top:'35%'}}/><small className="branch-label yes">true</small><Handle id="false" type="source" position={Position.Right} style={{top:'75%'}}/><small className="branch-label no">false</small></> : data.nodeType === 'WaitForApproval' ? <><Handle id="approved" type="source" position={Position.Right} style={{top:'25%'}}/><small className="branch-label yes">approved</small><Handle id="rejected" type="source" position={Position.Right} style={{top:'52%'}}/><small className="branch-label no">rejected</small><Handle id="returned" type="source" position={Position.Right} style={{top:'79%'}}/><small className="branch-label no">returned</small></> : !end && <Handle type="source" position={Position.Right}/>}
  </div>;
}
const nodeTypes = { workflow: WorkflowNodeView };
function encodeGraph(graph: WorkflowGraph) {
  return { nodes: graph.nodes.map(node => ({ id: node.id, type: node.data.nodeType, position: node.position, data: { label: node.data.label }, config: node.data.config || {} })), edges: graph.edges };
}

export function WorkflowCanvas({ value, onChange, onSelect }: { value: WorkflowGraph; onChange: (graph: WorkflowGraph) => void; onSelect: (id: string) => void }) {
  const onNodesChange = useCallback((changes: NodeChange[]) => onChange({ ...value, nodes: applyNodeChanges(changes, value.nodes) }), [value, onChange]);
  const onEdgesChange = useCallback((changes: EdgeChange[]) => onChange({ ...value, edges: applyEdgeChanges(changes, value.edges) }), [value, onChange]);
  const onConnect = useCallback((connection: Connection) => onChange({ ...value, edges: addEdge(connection, value.edges) }), [value, onChange]);
  return <div className="workflow-canvas"><ReactFlow nodes={value.nodes} edges={value.edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect} onNodeClick={(_event,node)=>onSelect(node.id)} fitView><Background/><MiniMap/><Controls/></ReactFlow></div>;
}

export function WorkflowStudio({ token, api, onClose }: { token: string; api: <T>(path: string, token: string, options?: RequestInit) => Promise<T>; onClose: () => void }) {
  const [graph, setGraph] = useState<WorkflowGraph>(starter);
  const [workflows, setWorkflows] = useState<any[]>([]);
  const [selected, setSelected] = useState<any>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string>();
  const load = async () => { try { const rows = await api<any[]>('/workflows', token); setWorkflows(rows); } catch (error) { setMessage((error as Error).message); } };
  useEffect(() => { void load(); }, []);
  const save = async () => {
    setBusy(true); setMessage('');
    try {
      if (!selected) {
        const created = await api<any>('/workflows', token, { method: 'POST', body: JSON.stringify({ code: `CRM_FLOW_${Date.now()}`, name: 'Service request flow', graph: encodeGraph(graph) }) }); setSelected(created);
      } else {
        await api(`/workflows/${selected.id}/draft`, token, { method: 'PATCH', body: JSON.stringify({ graph: encodeGraph(graph), expectedVersionId: selected.versions?.[0]?.id }) });
      }
      await load();
      const refreshed = (await api<any[]>('/workflows', token)).find(row=>row.id=== (selected?.id || workflows.at(-1)?.id));
      if (refreshed) { setSelected(refreshed); if(refreshed.versions?.[0]) setGraph(decodeGraph(refreshed.versions[0].graph)); }
      setMessage('Draft saved.');
    } catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  };
  const publish = async () => { if (!selected) return; setBusy(true); try { await api(`/workflows/${selected.id}/publish`, token, { method: 'POST', body: JSON.stringify({ expectedVersionId: selected.versions?.[0]?.id }) }); const rows = await api<any[]>('/workflows', token); setWorkflows(rows); const refreshed = rows.find(row=>row.id===selected.id); if(refreshed){setSelected(refreshed);if(refreshed.versions?.[0])setGraph(decodeGraph(refreshed.versions[0].graph));} setMessage('Published version is immutable.'); } catch (error) { setMessage((error as Error).message); } finally { setBusy(false); } };
  const addNode = (label: string, nodeType: string) => setGraph(current => ({ ...current, nodes: [...current.nodes, { id: `${nodeType}-${Date.now()}`, position: { x: 250, y: 300 + current.nodes.length * 38 }, data: { label, nodeType, config: {} }, type: 'workflow' }] }));
  const selectSaved = (id: string) => { const row = workflows.find(w=>w.id===id); setSelected(row||null); if(row?.versions?.[0]) setGraph(decodeGraph(row.versions[0].graph)); };
  const selectedNode = graph.nodes.find(node=>node.id===selectedNodeId);
  const updateNode = (field: string, raw: string) => {
    if (!selectedNode) return;
    let value: unknown = raw;
    if (raw === 'true') value = true; else if (raw === 'false') value = false; else if (raw !== '' && !Number.isNaN(Number(raw))) value = Number(raw);
    setGraph(current => ({ ...current, nodes: current.nodes.map(node => node.id === selectedNode.id ? { ...node, data: field === 'label' ? { ...node.data, label: raw } : { ...node.data, config: { ...(node.data.config || {}), [field]: value } } } : node) }));
  };
  const configFields: Record<string,string[]> = { SetWorkflowVariable:['key','value'], IfThenElse:['path','operator','value'], Switch:['path'], SetTicketStatus:['status'], AddActivityLog:['action','message'], AssignTeam:['team'], CreateTask:['title','description','assignedRole'], WaitForApproval:['assignedRole'], ManualReview:['title','description','assignedRole'], WaitForTaskCompletion:['taskId'] };
  return <div className="studio-shell"><div className="studio-top"><div><div className="eyebrow">LOW-CODE ORCHESTRATION</div><h1>Workflow Studio</h1></div><div className="studio-actions"><button className="outline-button" onClick={()=>{setGraph(starter);setSelected(null);setSelectedNodeId(undefined)}}>New draft</button><button className="outline-button" onClick={()=>void save()} disabled={busy}>Save draft</button><button className="primary" onClick={()=>void publish()} disabled={busy||!selected}>Publish version</button><button className="close-button" onClick={onClose}>×</button></div></div><div className="studio-body"><aside className="node-toolbox"><small>TOOLBOX</small><b>Flow control</b>{[['Start','Start'],['End','End'],['If / then / else','IfThenElse'],['Switch','Switch']].map(([name,type])=><button key={type} onClick={()=>addNode(name,type)}>{name}</button>)}<b>Data & ticket</b>{[['Set variable','SetWorkflowVariable'],['Set ticket status','SetTicketStatus'],['Add activity','AddActivityLog'],['Assign team','AssignTeam'],['Create task','CreateTask']].map(([name,type])=><button key={type} onClick={()=>addNode(name,type)}>{name}</button>)}<b>Human tasks</b>{[['Wait for approval','WaitForApproval'],['Manual review','ManualReview'],['Wait for task','WaitForTaskCompletion']].map(([name,type])=><button key={type} onClick={()=>addNode(name,type)}>{name}</button>)}<b>Unavailable actions</b><p>Banking and generic REST actions stay disabled until operation registry and approved fulfillment controls are available.</p></aside><main className="canvas-area"><WorkflowCanvas value={graph} onChange={setGraph} onSelect={setSelectedNodeId}/></main><aside className="workflow-properties"><small>PROPERTIES</small><b>{selectedNode?.data.nodeType || 'Selected node'}</b>{selectedNode?<><label className="property-label">Node label<input value={selectedNode.data.label||''} onChange={e=>updateNode('label',e.target.value)}/></label>{(configFields[selectedNode.data.nodeType]||[]).map(field=><label className="property-label" key={field}>{field}<input value={String(selectedNode.data.config?.[field] ?? '')} onChange={e=>updateNode(field,e.target.value)} placeholder={field==='operator'?'eq, neq, exists, contains, gt, gte, lt, lte':''}/></label>)}<button className="danger-button" onClick={()=>{setGraph(current=>({...current,nodes:current.nodes.filter(n=>n.id!==selectedNode.id),edges:current.edges.filter(e=>e.source!==selectedNode.id&&e.target!==selectedNode.id)}));setSelectedNodeId(undefined)}} disabled={['Start','End'].includes(selectedNode.data.nodeType)}>Delete node</button></>:<p>Select a node on the canvas to edit its properties.</p>}<button className="outline-button" onClick={()=>navigator.clipboard.writeText(JSON.stringify(encodeGraph(graph),null,2)).then(()=>setMessage('Workflow JSON copied.'))}>Copy workflow JSON</button><select value={selected?.id||''} onChange={e=>selectSaved(e.target.value)}><option value="">Saved workflows</option>{workflows.map(w=><option key={w.id} value={w.id}>{w.name} {w.versions?.[0]?.published?'(published)':'(draft)'}</option>)}</select>{message&&<div className="studio-message">{message}</div>}</aside></div></div>;
}
