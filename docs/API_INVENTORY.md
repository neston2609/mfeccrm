# API Inventory

The source-verified Banking inventory, methods, request/response notes, auth, side effects, and idempotency findings live in [`EXISTING_BANKING_ANALYSIS.md`](./EXISTING_BANKING_ANALYSIS.md#api-inventory-source-verified).

## CRM API (initial foundation)

Authenticated employee endpoints use a server-side `HttpOnly`, `SameSite=Strict` session cookie and `X-CSRF-Token` on non-idempotent browser requests. API docs are exposed by the CRM Nest app at `/docs`.

| Method/path | Authentication | Purpose / effects |
|---|---|---|
| `GET /api/health` | Public, non-sensitive operational counts only | Service status and integration mode. |
| `POST /api/auth/login` | Credentials | Creates a hashed server-side session, sets secure session and CSRF cookies. |
| `GET /api/auth/session` | CRM session cookie | Current user/roles. |
| `POST /api/auth/logout` | CRM session + CSRF | Deletes current session. |
| `GET /api/customers/search?q=&page=&pageSize=&product=` | CRM session; `customer.search` | Candidate results from Banking provider; exactness explicitly indicated; no auto-selection. |
| `POST /api/customers/references` | CRM session; `customer.view` | Explicitly links selected Banking Customer.id to CRM reference; no customer master copy. |
| `GET /api/customers/:bankingCustomerId/360` | CRM session; `customer.view` | On-demand Banking 360 plus CRM tickets; returns masked view. |
| `GET /api/tickets` | CRM session; `ticket.view` | Paginated CRM records. |
| `POST /api/tickets` | CRM session + CSRF; `ticket.create` | Transactionally creates interaction/service request/case and generated number. |
| `PATCH /api/tickets/:id/status` | CRM session + CSRF; `ticket.update` | Enforced lifecycle transition; approvals cannot be bypassed through it. |
| `POST /api/tickets/:id/assign` | CRM session + CSRF; `ticket.assign` | Creates assignment history entry. |
| `POST /api/tickets/:id/queue-approval` | CRM session + CSRF; `ticket.update` | Queues a snapshot-bound human approval on eligible request. |
| `GET /api/tickets/:id` | CRM session; `ticket.view` | Ticket subtype, customer reference, assignments and activity history. |
| `GET /api/approvals` | CRM session; `approval.view` | Pending approval inbox. |
| `POST /api/approvals/:id/decision` | CRM session + CSRF; decision permission | Snapshot validation, Maker-Checker check, decision/audit transaction. |
| `GET /api/catalog` | CRM session | Seeded service definitions (manual fulfillment). |
| `GET /api/reports/summary` | CRM session; `ticket.view` | Database-derived counts. |
| `GET /api/admin/banking-integration` | CRM Administrator | Sanitized integration status; no secrets. |
| `GET /api/workflows` | CRM session; `workflow.view` | Workflow definitions and recent version metadata. |
| `POST /api/workflows` | CRM workflow editor + CSRF | Creates validated workflow draft. |
| `PATCH /api/workflows/:id/draft` | Draft author/admin + CSRF | Updates draft or creates a newer draft after publish. |
| `POST /api/workflows/:id/publish` | Supervisor/admin + CSRF; maker-checker | Validates and immutably publishes draft. |
| `POST /api/workflows/:id/clone` | CRM workflow editor + CSRF | Clones version/definition into new draft. |
| `POST /api/workflows/:id/execute` | Supervisor/admin; `workflow.execute` | Starts durable workflow instance for active published definition. |
| `GET /api/workflow-instances` | CRM session; `workflow.view` | Recent workflow executions and step outputs. |
| `GET /api/tasks` | CRM session; role/assignee scope | Open tasks visible to role or directly assigned user. |
| `POST /api/tasks/:id/complete` | CRM session + CSRF; `task.complete` | Completes authorized task; resumes linked flow. |
| `POST /api/integrations/genesys/interactions` | Dedicated `API_KEY_GENESYS_CRM` | Creates an interaction using same ticket service rules. |

Current CRM endpoints are a foundation and do not yet implement the full set of prompted routes, operation registry, complete RBAC data scopes, or full workflow engine semantics. Implemented graph nodes are limited and Banking/REST action nodes are blocked.
