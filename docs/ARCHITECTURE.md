# MFEC Banking CRM Architecture

```mermaid
flowchart LR
  Employee[Employee Browser] -->|HttpOnly session + CSRF| Web[React / Vite CRM]
  Web --> API[NestJS modular monolith API]
  API --> DB[(Independent CRM SQLite / PostgreSQL)]
  API -->|Authenticated REST; reads first| Bank[Bank of MFEC API]
  Worker[Persistent database-backed worker] --> DB
  API -->|Outbox / queued job| Worker
  Genesys[Genesys Cloud CX] -->|Scoped CRM API key| API
```

## Authority boundaries

Bank of MFEC remains authoritative for its Customer, CIF, products, transactions and credentials. CRM persists only stable source/customer identifiers in `CustomerReference`; tickets use the CRM UUID reference. Customer data is fetched on demand, not copied into CRM. No direct Banking database connection exists.

CRM is authoritative for interaction, request, case, assignment, activity, approval, catalog, workflow definitions, integration diagnostics and audit. The project is a modular monolith organized around Nest services and a separate React app; API and worker processes use the same independent CRM database.

## Security baseline

- Session tokens are stored hashed in CRM DB; browser receives HttpOnly, SameSite=Strict cookie. Mutating browser requests require a separate CSRF cookie/header pair.
- National ID/mobile/account values are masked at presentation boundary and omitted from logs. Full sensitive data is not persisted in CRM.
- Banking destination must use HTTPS outside local development and hostname must be allowlisted. Redirects are disabled; TLS verification is not bypassed. Credentials stay server-side.
- All Banking writes remain disabled. Credit-card Basic authentication is a compatibility adapter only and must be a temporary authorized-demo credential profile.
- This synthetic source system is not a claim of regulatory compliance or production banking readiness.

## Persistence / deployment

SQLite WAL with local file storage is the default standalone profile. An independent PostgreSQL Prisma schema is provided, but PostgreSQL migration, seed and runtime behavior have not yet been tested. Native process deployment uses API plus worker; no containers, Redis, or mandatory cloud components.

## ER overview

```mermaid
erDiagram
  User ||--o{ UserRole : has
  Role ||--o{ UserRole : grants
  Role ||--o{ RolePermission : maps
  Permission ||--o{ RolePermission : includes
  CustomerReference ||--o{ Ticket : references
  Ticket ||--o| Interaction : specializes
  Ticket ||--o| ServiceRequest : specializes
  Ticket ||--o| CaseRecord : specializes
  Ticket ||--o{ TicketAssignment : assigned
  Ticket ||--o{ TicketActivity : records
  WorkflowDefinition ||--o{ WorkflowVersion : versions
  WorkflowVersion ||--o{ WorkflowInstance : runs
  WorkflowInstance ||--o{ WorkflowExecutionStep : steps
```
