import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, AlertCircle, ArrowDownRight, ArrowUpRight, Bell, BriefcaseBusiness, Building2, CheckCircle2, ChevronDown, CircleHelp, ClipboardList, Clock3, CreditCard, FileText, Gauge, Globe2, Headphones, Layers3, LogOut, Menu, Plus, RefreshCw, Search, Settings2, ShieldCheck, Users, Workflow } from 'lucide-react';
import './style.css';
import './theme.css';
import { WorkflowStudio } from './workflow';

type User = { id: string; username: string; displayName: string; roles: string[] };
type Ticket = { id: string; number: string; type: string; status: string; priority: string; subject: string; createdAt: string; customerReference?: { cifId: string } };
const navigation = [
  { group: 'WORKSPACE', items: [['Dashboard', Gauge], ['Customer Search', Search], ['Customer 360', Users], ['Interactions', Headphones], ['Service Requests', ClipboardList], ['Cases & Complaints', BriefcaseBusiness], ['Transaction Disputes', CreditCard]] },
  { group: 'MY WORK', items: [['My Work', Layers3], ['My Tasks', CheckCircle2], ['My Approvals', ShieldCheck], ['Reconciliation', AlertCircle]] },
  { group: 'INSIGHTS', items: [['Reports', Activity]] },
  { group: 'ADMINISTRATION', items: [['Service Catalog', FileText], ['Workflow Studio', Workflow], ['Banking Integration', Building2], ['Audit Logs', Clock3], ['Settings', Settings2]] },
] as const;

async function api<T>(path: string, _token: string, options: RequestInit = {}): Promise<T> {
  const csrf = document.cookie.split(';').map(part=>part.trim()).find(part=>part.startsWith('mfec_crm_csrf='))?.slice('mfec_crm_csrf='.length) || '';
  const method = (options.method || 'GET').toUpperCase();
  const response = await fetch(`/api${path}`, { ...options, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...(method !== 'GET' ? {'X-CSRF-Token':decodeURIComponent(csrf)} : {}), ...options.headers } });
  if (!response.ok) { const body = await response.json().catch(() => ({})); throw new Error(body.message || `Request failed (${response.status})`); }
  return response.status === 204 ? undefined as T : response.json();
}

function App() {
  const [token, setToken] = useState('session-cookie');
  const [user, setUser] = useState<User | null>(null);
  const [login, setLogin] = useState({ username: 'admin', password: '' });
  const [loginError, setLoginError] = useState('');
  const [page, setPage] = useState('Dashboard');
  const [drawer, setDrawer] = useState(false);
  const [expandedGroup, setExpandedGroup] = useState<string | null>('WORKSPACE');
  const [query, setQuery] = useState('');
  const [customerResults, setCustomerResults] = useState<any>(null);
  const [customer, setCustomer] = useState<any>(null);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [summary, setSummary] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [ticketType, setTicketType] = useState('SERVICE_REQUEST');
  const [ticketSubject, setTicketSubject] = useState('');
  const [ticketService, setTicketService] = useState('CALLBACK');
  const [services, setServices] = useState<any[]>([]);
  const [language, setLanguage] = useState('EN');
  const [connection, setConnection] = useState<any>(null);

  const reload = async (auth = token) => {
    if (!auth) return;
    setLoading(true); setError('');
    try {
      const [me, t, s, c, catalog] = await Promise.all([
        api<{ user: User }>('/auth/session', auth), api<{ items: Ticket[] }>('/tickets?pageSize=8', auth), api<any>('/reports/summary', auth), api<any>('/admin/banking-integration', auth), api<any[]>('/catalog', auth),
      ]);
      setUser(me.user); setTickets(t.items); setSummary(s); setConnection(c); setServices(catalog);
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to load CRM'); if ((e as Error).message.includes('session')) { localStorage.removeItem('crm-token'); setToken(''); } }
    finally { setLoading(false); }
  };
  useEffect(() => { if (token) void reload(); }, [token]);

  const signIn = async (event: React.FormEvent) => {
    event.preventDefault(); setLoginError('');
    try {
      const result = await fetch('/api/auth/login', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(login) });
      const data = await result.json(); if (!result.ok) throw new Error(data.message || 'Sign-in failed');
      setToken('session-cookie');
    } catch (e) { setLoginError((e as Error).message); }
  };
  const logout = async () => { try { await api('/auth/logout', token, { method: 'POST' }); } catch { /* session may have expired */ } setToken(''); setUser(null); };

  const searchCustomers = async (event: React.FormEvent) => {
    event.preventDefault(); setLoading(true); setError(''); setCustomer(null);
    try { setCustomerResults(await api(`/customers/search?q=${encodeURIComponent(query)}&page=1&pageSize=20`, token)); }
    catch (e) { setError((e as Error).message); setCustomerResults(null); }
    finally { setLoading(false); }
  };
  const openCustomer = async (item: any) => {
    setLoading(true); setError('');
    try {
      const reference = await api<any>('/customers/references', token, { method: 'POST', body: JSON.stringify({ bankingCustomerId: item.id }) });
      const profile = await api<any>(`/customers/${encodeURIComponent(item.id)}/360`, token);
      setCustomer({ ...profile, customer: reference.customer, reference: reference.reference }); setPage('Customer 360');
    } catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  };
  const createTicket = async (event: React.FormEvent) => {
    event.preventDefault(); setError('');
    try {
      await api('/tickets', token, { method: 'POST', body: JSON.stringify({ type: ticketType, subject: ticketSubject, customerReferenceId: customer?.reference?.id, serviceCode: ticketService, requestData: {}, category: 'GENERAL' }) });
      setShowCreate(false); setTicketSubject(''); await reload();
    } catch (e) { setError((e as Error).message); }
  };

  const items = navigation.flatMap(group => group.items.map(([name]) => name));
  const statTotal = summary?.total || 0;
  const ticketCounts = useMemo(() => Object.fromEntries((summary?.ticketGroups || []).map((g: any) => [`${g.type}:${g.status}`, g._count._all])), [summary]);

  if (!token || !user) return <div className="login-screen"><div className="login-card"><div className="logo-mark">M</div><span className="eyebrow">MFEC · SERVICE ORCHESTRATION</span><h1>Banking CRM</h1><p>Securely sign in to the customer service workspace.</p><form onSubmit={signIn}><label>Username<input value={login.username} onChange={e => setLogin({ ...login, username: e.target.value })} autoComplete="username"/></label><label>Password<input type="password" value={login.password} onChange={e => setLogin({ ...login, password: e.target.value })} autoComplete="current-password"/></label>{loginError && <div className="form-error"><AlertCircle size={16}/>{loginError}</div>}<button className="primary wide">Sign in <span>→</span></button></form><small>First run: configure <code>CRM_ADMIN_PASSWORD</code>, then run <code>npm run db:seed</code>.</small></div><div className="login-aside"><div className="eyebrow">CUSTOMER SERVICE · CONNECTED</div><h2>One workspace.<br/>Every customer journey.</h2><p>Independent CRM records connected to Bank of MFEC through secured, read-only APIs.</p><div className="aside-foot"><ShieldCheck size={16}/> Banking writes disabled by default</div></div></div>;

  return <div className="app-shell">
    <aside className={`sidebar ${drawer ? 'open' : ''}`}>
      <div className="brand"><div className="logo-mark small">M</div><div><strong>MFEC <span>CRM</span></strong><small>SERVICE PLATFORM</small></div><button className="sidebar-close" onClick={() => setDrawer(false)}><ChevronDown size={17}/></button></div>
      <div className="tenant"><span className="tenant-icon"><Building2 size={16}/></span><div><b>Bank of MFEC</b><small>Customer Operations</small></div><ChevronDown size={14}/></div>
      <nav>{navigation.map(group => { const expanded = expandedGroup === group.group; return <div className={`nav-group ${expanded ? 'expanded' : ''}`} key={group.group}><button className="nav-label nav-group-toggle" aria-expanded={expanded} onClick={() => setExpandedGroup(expanded ? null : group.group)}><span>{group.group}</span><ChevronDown size={16}/></button>{expanded && <div className="nav-submenu">{group.items.map(([name, Icon]) => <button key={name} className={`nav-item ${page === name ? 'active' : ''}`} onClick={() => { setPage(name); setExpandedGroup(group.group); setDrawer(false); }}><Icon size={18}/><span>{name}</span>{name === 'My Approvals' && summary?.pendingApprovals > 0 && <em>{summary.pendingApprovals}</em>}</button>)}</div>}</div>; })}</nav>
      <div className="sidebar-bottom"><div className="environment"><i/> Connected workspace <b>DEMO</b></div><div className="user-card"><div className="avatar">{user.displayName.slice(0,1)}</div><div><b>{user.displayName}</b><small>{user.roles.join(' · ')}</small></div><button title="Sign out" onClick={logout}><LogOut size={16}/></button></div></div>
    </aside>
    <main className="main-area">
      <header className="topbar"><button className="mobile-menu" onClick={() => setDrawer(!drawer)}><Menu/></button><div className="breadcrumbs">Workspace <span>/</span> <b>{page}</b></div><div className="top-actions"><div className="system-health"><i className={connection?.provider === 'BANK_OF_MFEC' ? 'blue' : ''}/>{connection?.provider === 'BANK_OF_MFEC' ? 'Banking connected' : 'Demo provider'}</div><button className="icon-button" title="Refresh" onClick={() => void reload()}><RefreshCw size={17}/></button><button className="icon-button notification" title="Notifications"><Bell size={17}/><i/></button><button className="language" onClick={() => setLanguage(language === 'EN' ? 'TH' : 'EN')}><Globe2 size={16}/>{language}<ChevronDown size={13}/></button><div className="mini-avatar">{user.displayName.slice(0,1)}</div></div></header>
      <section className="page-content">
        {error && <div className="error-banner"><AlertCircle size={16}/>{error}<button onClick={() => setError('')}>×</button></div>}
        {page === 'Dashboard' && <>
          <div className="page-heading"><div><div className="eyebrow">TUESDAY, DECEMBER 01, 2026 <span className="muted-dot">·</span> DAILY OVERVIEW</div><h1>Good morning, {user.displayName.split(' ')[0]}</h1><p>Here’s the service operations overview for your workspace.</p></div><button className="primary" onClick={() => setShowCreate(true)}><Plus size={16}/> Create ticket</button></div>
          <div className="metric-grid"><Metric title="My open tickets" value={String(statTotal).padStart(2,'0')} change="Live from CRM" Icon={ClipboardList} tone="blue"/><Metric title="Pending approvals" value={String(summary?.pendingApprovals || 0).padStart(2,'0')} change="Action required" Icon={ShieldCheck} tone="amber"/><Metric title="Service requests" value={String((summary?.ticketGroups || []).filter((g: any) => g.type === 'SERVICE_REQUEST').reduce((a: number,g: any)=>a+g._count._all,0)).padStart(2,'0')} change="All statuses" Icon={Layers3} tone="violet"/><Metric title="Active cases" value={String((summary?.ticketGroups || []).filter((g: any) => g.type === 'CASE' && !['CLOSED','RESOLVED'].includes(g.status)).reduce((a: number,g: any)=>a+g._count._all,0)).padStart(2,'0')} change="Across CRM" Icon={BriefcaseBusiness} tone="green"/></div>
          <div className="dashboard-grid"><section className="panel tickets-panel"><div className="panel-heading"><div><h2>Recent tickets</h2><p>Customer service activity across your team</p></div><button className="text-button" onClick={() => setPage('My Work')}>View all <span>→</span></button></div><TicketTable tickets={tickets} onOpen={item => { setPage(item.type === 'CASE' ? 'Cases & Complaints' : item.type === 'INTERACTION' ? 'Interactions' : 'Service Requests'); }}/></section><section className="panel channel-panel"><div className="panel-heading"><div><h2>Workspace status</h2><p>Live integration health</p></div><button className="more-button">···</button></div><div className="integration-card"><div className="integration-icon"><Building2 size={19}/></div><div><b>Bank of MFEC</b><small>{connection?.provider === 'BANK_OF_MFEC' ? 'API provider configured' : 'Offline demo data'}</small></div><span className={`pill ${connection?.provider === 'BANK_OF_MFEC' ? 'blue' : 'neutral'}`}><i/>{connection?.provider || 'MOCK'}</span></div><div className="status-row"><span>Banking write operations</span><b className="disabled-state"><i/> Disabled</b></div><div className="status-row"><span>CRM records</span><b>{statTotal} tickets</b></div><div className="status-row"><span>Pending approvals</span><b>{summary?.pendingApprovals || 0}</b></div><button className="outline-button full" onClick={() => setPage('Banking Integration')}>View integration details <span>→</span></button></section></div>
          <div className="bottom-grid"><section className="panel workload-panel"><div className="panel-heading"><div><h2>Ticket distribution</h2><p>Volume by record type</p></div><span className="date-filter">Last 30 days <ChevronDown size={14}/></span></div><div className="distribution">{['INTERACTION','SERVICE_REQUEST','CASE'].map((type,i)=>{const count=(summary?.ticketGroups||[]).filter((x:any)=>x.type===type).reduce((a:number,x:any)=>a+x._count._all,0);const percent=statTotal?Math.round(count/statTotal*100):0;return <div className="distribution-row" key={type}><div><span className={`legend l${i}`}/><span>{type === 'SERVICE_REQUEST' ? 'Service requests' : type.charAt(0)+type.slice(1).toLowerCase()+'s'}</span><b>{count}</b></div><div className="progress"><i style={{width:`${percent}%`}}/></div></div>})}</div></section><section className="panel attention-panel"><div className="panel-heading"><div><h2>Needs attention</h2><p>Items requiring your attention</p></div><span className="attention-count">{summary?.pendingApprovals || 0}</span></div><div className="attention-item"><div className="attention-icon"><ShieldCheck size={17}/></div><div><b>Pending approvals</b><small>Requests awaiting a decision</small></div><button onClick={() => setPage('My Approvals')}>Review <span>→</span></button></div><div className="attention-item"><div className="attention-icon orange"><Clock3 size={17}/></div><div><b>Overdue service levels</b><small>SLA policies not configured yet</small></div><button onClick={() => setPage('Settings')}>Configure <span>→</span></button></div></section></div>
        </>}
        {page === 'Customer Search' && <><div className="page-heading"><div><div className="eyebrow">CUSTOMER SERVICE</div><h1>Customer search</h1><p>Search candidates in the authoritative Bank of MFEC API. Partial matches are never auto-selected.</p></div></div><form className="search-panel" onSubmit={searchCustomers}><Search size={18}/><input placeholder="Search by CIF, customer ID, National ID, phone or name" value={query} onChange={e=>setQuery(e.target.value)}/><button className="primary" disabled={loading}>{loading?'Searching…':'Search customers'}</button></form>{customerResults&&<section className="panel search-results"><div className="panel-heading"><div><h2>Search results <span className="count-badge">{customerResults.total}</span></h2><p>Choose the correct record to open Customer 360.</p></div><span className="pill neutral">{customerResults.source}</span></div><div className="table-wrap"><table><thead><tr><th>Customer</th><th>CIF</th><th>Customer ID</th><th>Segment</th><th>KYC</th><th>Match</th><th/></tr></thead><tbody>{customerResults.items.map((item:any)=><tr key={item.id}><td><b>{item.englishName}</b><small>{item.thaiName}</small></td><td>{item.cif}</td><td><code>{item.id}</code></td><td>{item.segment}</td><td><span className="pill green">{item.kycStatus}</span></td><td>{item.exactMatch?<span className="pill green">Exact · {item.exactMatchFields.join(', ')}</span>:<span className="pill amber">Candidate only</span>}</td><td><button className="text-button" onClick={()=>void openCustomer(item)}>Open 360 →</button></td></tr>)}</tbody></table></div></section>}</>}
        {page === 'Customer 360' && customer && <><div className="page-heading"><div><div className="eyebrow">CUSTOMER WORKSPACE <span className="muted-dot">·</span> BANKING DATA + CRM HISTORY</div><h1>{customer.customer.englishName}</h1><p>{customer.customer.thaiName} <span className="muted-dot">·</span> CIF {customer.reference.cifId}</p></div><button className="primary" onClick={()=>setShowCreate(true)}><Plus size={16}/> Create ticket</button></div><div className="profile-strip"><div className="avatar large">{customer.customer.englishName.slice(0,1)}</div><div className="profile-identity"><b>{customer.customer.englishName}</b><span>{customer.customer.thaiName}</span></div><div className="profile-field"><small>SEGMENT</small><b>{customer.customer.segment || '—'}</b></div><div className="profile-field"><small>KYC STATUS</small><b><span className="pill green">{customer.customer.kycStatus}</span></b></div><div className="profile-field"><small>VIP</small><b>{customer.customer.vip?'Yes':'No'}</b></div><div className="profile-field"><small>BANKING CONNECTION</small><b><span className="connection-dot"/> {customer.source}</b></div></div><div className="section-tabs"><button className="selected">Overview</button><button>Profile</button><button>Accounts</button><button>Credit Cards</button><button>Loans</button><button>Interactions</button><button>Service history</button></div><div className="dashboard-grid customer-grid"><section className="panel"><div className="panel-heading"><div><h2>Banking relationship</h2><p>Read-only data supplied by Bank of MFEC</p></div><span className="pill blue">BANKING DATA</span></div><div className="product-summary">{[['Deposit accounts',customer.banking.accounts?.length||0],['Credit cards',customer.banking.cards?.length||0],['Loans',customer.banking.loans?.length||0],['Investments',customer.banking.investments?.length||0]].map(([name,val])=><div className="product-tile" key={name}><small>{name}</small><b>{val}</b></div>)}</div><div className="privacy-note"><ShieldCheck size={16}/> Sensitive identifiers are masked. Banking products are read-only.</div></section><section className="panel"><div className="panel-heading"><div><h2>CRM service history</h2><p>CRM-owned interactions, requests and cases</p></div><button className="primary compact" onClick={()=>setShowCreate(true)}><Plus size={14}/> New</button></div><TicketTable tickets={customer.crm.tickets} onOpen={()=>setPage('My Work')}/></section></div></>}
        {page === 'Workflow Studio' ? <WorkflowStudio token={token} api={api} onClose={()=>setPage('Dashboard')}/> : page !== 'Dashboard' && page !== 'Customer Search' && page !== 'Customer 360' && <OperationalPage page={page} token={token} tickets={tickets} services={services} reload={()=>void reload()} onCreate={()=>setShowCreate(true)}/>}
      </section>
      <footer className="footer"><span>MFEC Banking CRM <b>·</b> Independent service platform</span><span><i/> All times shown in Asia/Bangkok <b>·</b> UTC storage</span></footer>
    </main>
    {showCreate&&<div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setShowCreate(false)}}><form className="modal" onSubmit={createTicket}><div className="modal-head"><div><div className="eyebrow">NEW CRM RECORD</div><h2>Create a ticket</h2></div><button type="button" className="close-button" onClick={()=>setShowCreate(false)}>×</button></div><label>Record type<select value={ticketType} onChange={e=>setTicketType(e.target.value)}><option value="SERVICE_REQUEST">Service request</option><option value="CASE">Case / complaint</option><option value="INTERACTION">Interaction</option></select></label><label>Subject<input required value={ticketSubject} onChange={e=>setTicketSubject(e.target.value)} placeholder="Briefly describe the customer need"/></label>{ticketType==='SERVICE_REQUEST'&&<label>Service catalog item<select value={ticketService} onChange={e=>setTicketService(e.target.value)}>{services.map(s=><option key={s.code} value={s.code}>{s.nameEn}</option>)}</select></label>}<div className="modal-customer">{customer?<><Users size={16}/> Linked customer <b>{customer.reference.cifId}</b><button type="button" className="link-button" onClick={()=>setCustomer(null)}>Remove</button></>:<><CircleHelp size={16}/> Unidentified record. Link customer later from Customer Search.</>}</div><div className="modal-actions"><button type="button" className="outline-button" onClick={()=>setShowCreate(false)}>Cancel</button><button className="primary"><Plus size={15}/> Create record</button></div></form></div>}
  </div>;
}

function Metric({title,value,change,Icon,tone}:{title:string;value:string;change:string;Icon:any;tone:string}) { return <div className="metric-card"><div className="metric-top"><span>{title}</span><i className={`metric-icon ${tone}`}><Icon size={17}/></i></div><div className="metric-value">{value}</div><div className="metric-change"><span className={tone==='amber'?'amber-text':'positive'}>{tone==='amber'?<ArrowDownRight size={14}/>:<ArrowUpRight size={14}/>} {change}</span><span>this month</span></div></div>; }

function TicketTable({tickets,onOpen}:{tickets:Ticket[];onOpen:(t:Ticket)=>void}) { return <div className="table-wrap"><table><thead><tr><th>Ticket</th><th>Type</th><th>Status</th><th>Priority</th><th>Updated</th></tr></thead><tbody>{tickets?.length?tickets.map(t=><tr key={t.id} onClick={()=>onOpen(t)}><td><b className="ticket-number">{t.number}</b><small>{t.subject}</small></td><td>{t.type.replace('_',' ')}</td><td><span className={`pill ${t.status==='COMPLETED'||t.status==='CLOSED'||t.status==='RESOLVED'?'green':t.status.includes('PENDING')?'amber':'blue'}`}>{t.status.replaceAll('_',' ')}</span></td><td><span className="priority"><i className={t.priority==='HIGH'?'high':''}/>{t.priority}</span></td><td>{new Date(t.createdAt).toLocaleDateString('en-GB',{day:'2-digit',month:'short'})}</td></tr>):<tr><td colSpan={5} className="empty-row">No CRM tickets yet. Create a ticket to start a service record.</td></tr>}</tbody></table></div>; }

function OperationalPage({page,token,tickets,services,reload,onCreate}:{page:string;token:string;tickets:Ticket[];services:any[];reload:()=>void;onCreate:()=>void}) {
  const [approvals,setApprovals]=useState<any[]>([]);const [status,setStatus]=useState('');
  useEffect(()=>{if(page==='My Approvals') api<any[]>('/approvals',token).then(setApprovals).catch(e=>setStatus(e.message));},[page,token]);
  const decide=async(id:string,decision:string)=>{try{await api(`/approvals/${id}/decision`,token,{method:'POST',body:JSON.stringify({decision,comment:''})});setApprovals(approvals.filter(x=>x.id!==id));reload();}catch(e){setStatus((e as Error).message);}};
  return <><div className="page-heading"><div><div className="eyebrow">SERVICE OPERATIONS</div><h1>{page}</h1><p>Manage live CRM records with audited, backend-enforced state.</p></div>{['Interactions','Service Requests','Cases & Complaints','Transaction Disputes','My Work','My Tasks'].includes(page)&&<button className="primary" onClick={onCreate}><Plus size={16}/> Create record</button>}</div>
    {page==='My Approvals'?<section className="panel"><div className="panel-heading"><div><h2>Pending approvals</h2><p>Maker-checker review queue</p></div><span className="pill amber">{approvals.length} pending</span></div>{status&&<div className="form-error">{status}</div>}{approvals.length?approvals.map(a=><div className="approval-row" key={a.id}><div className="approval-icon"><ShieldCheck/></div><div><b>Approval request</b><small>Assigned role: {a.assignedRole} · Snapshot verified</small><code>{a.snapshotHash.slice(0,18)}…</code></div><div className="approval-actions"><button className="outline-button" onClick={()=>void decide(a.id,'RETURNED')}>Return</button><button className="danger-button" onClick={()=>void decide(a.id,'REJECTED')}>Reject</button><button className="primary" onClick={()=>void decide(a.id,'APPROVED')}>Approve</button></div></div>):<div className="empty-state"><ShieldCheck size={28}/><b>Nothing waiting for approval</b><span>Pending maker-checker tasks will appear here.</span></div>}</section>:null}
    {page==='Service Catalog'?<section className="panel"><div className="panel-heading"><div><h2>Active catalog items</h2><p>Unconfigured fulfillment defaults to manual operations.</p></div><button className="outline-button">Catalog settings</button></div><div className="catalog-grid">{services.map(service=><div className="catalog-card" key={service.code}><div className="catalog-icon"><FileText size={18}/></div><span className="pill neutral">{service.category}</span><h3>{service.nameEn}</h3><p>{service.nameTh}</p><div className="catalog-meta"><span>Manual fulfillment</span><span className="status-active"><i/> Active</span></div></div>)}</div></section>:null}
    {page==='Banking Integration'?<section className="panel integration-settings"><div className="panel-heading"><div><h2>Bank of MFEC connection</h2><p>Authenticated REST connector configuration</p></div><span className="pill blue"><i/> {status?'Check configuration':'Configured by server'}</span></div><div className="notice"><ShieldCheck size={18}/><div><b>Credentials are server-side only</b><span>Secrets are never returned to the browser. Change environment configuration and restart the API to rotate credentials.</span></div></div><div className="settings-grid"><Setting label="Provider" value={status||'BANK_OF_MFEC / MOCK fallback'}/><Setting label="Base API URL" value="Configured from BANKING_BASE_URL"/><Setting label="Authentication" value="X-API-Key · Credit card compatibility uses Basic Auth"/><Setting label="Outbound allowlist" value="BANKING_ALLOWED_HOSTS · HTTPS required in production"/><Setting label="Write operations" value="Disabled by default · no operation executes from this page"/><Setting label="Statement history extension" value="POST /api/credit-card/statements/history not found in inspected source"/></div><div className="limitation"><AlertCircle size={16}/> Current Bank of MFEC credit-card API requires Core Banking administrator Basic Authentication. Use only in an authorized demo environment; do not reuse as a permanent integration credential.</div></section>:null}
    {['Interactions','Service Requests','Cases & Complaints','Transaction Disputes','My Work','My Tasks','Reconciliation'].includes(page)&&<section className="panel"><div className="panel-heading"><div><h2>{page} queue</h2><p>Server-persisted ticket records</p></div><button className="outline-button" onClick={reload}><RefreshCw size={14}/> Refresh</button></div><TicketTable tickets={tickets.filter(t=>page==='Interactions'?t.type==='INTERACTION':page==='Service Requests'?t.type==='SERVICE_REQUEST':page==='Cases & Complaints'||page==='Transaction Disputes'?t.type==='CASE':true)} onOpen={()=>{}}/></section>}
    {!['My Approvals','Service Catalog','Banking Integration','Workflow Studio','Interactions','Service Requests','Cases & Complaints','Transaction Disputes','My Work','My Tasks','Reconciliation'].includes(page)&&<section className="panel workflow-placeholder"><Settings2 size={28}/><h2>{page} configuration</h2><p>This module is planned for a later implementation phase. Existing CRM tickets, customer references and banking integration remain available.</p></section>}
  </>;
}
function Setting({label,value}:{label:string;value:string}){return <div className="setting"><small>{label}</small><b>{value}</b></div>}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
