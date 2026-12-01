# Development Status

Updated: 2026-12-01

## Completed in current foundation

- [x] Inspected latest accessible Banking `main` source at `c2be6792134abc98df61212ab8e9f925b679bfae` and documented contracts in `docs/EXISTING_BANKING_ANALYSIS.md`.
- [x] Independent React/Vite + NestJS + Prisma CRM monorepo with SQLite schema and migration.
- [x] Server-side session and CSRF pattern; role model and permission tables; bootstrap admin seed (requires operator-provided password).
- [x] Customer reference matching prescribed source/customer ID + CIF unique constraints.
- [x] Candidate search, explicit customer selection/linking, candidate indicator limited to normalized Banking customer ID/CIF (never auto-select), masked read projection, on-demand Customer 360 integration.
- [x] CRM-owned transactional INT/SR/CASE ticket numbers, normalized subtype records, activity/audit entries, assignments, lifecycle validation.
- [x] Seeded manual service catalog items for all 12 requested baseline services.
- [x] Approval inbox foundation with approval snapshot hash, maker-checker check, backend-only decisions, stale snapshot rejection.
- [x] Persistent declarative workflow versioning, basic React Flow authoring, graph validation, worker runner for start/end, safe conditions, set-variable/status/log, team assignment, task waits, manual review and approval waits.
- [x] Bank of MFEC REST read connector with timeout, correlation ID, redirect rejection, HTTPS enforcement/host allowlist, integration logs and separate Basic compatibility profile for card read APIs.
- [x] Responsive English CRM operator UI with service queues, search, CRM ticket creation, customer 360, approvals, catalog, Banking integration details and a basic low-code workflow editor.
- [x] Native install/start/backup/restore scripts, Nginx reverse proxy example and systemd examples.
- [x] Companion change plan and Genesys initial API example documentation.

## Validation

- Vite is on compatible 6.4.x. To address Prisma 6's transitive `deepmerge-ts`/`effect` advisories without a Prisma major upgrade, root npm overrides pin patched compatible versions. `npm audit --omit=dev --audit-level=high` passes with zero production vulnerabilities; full-tree audit reports 19 moderate findings in development tooling only. The overrides were verified with Prisma client generation before the host engine limitation was identified, API tests and production build.
- Prisma SQLite client generation and all seven SQLite migrations, including `AuthLoginAttempt`, passed; migration status reports no pending migrations.
- Prisma SQLite schema validation and PostgreSQL schema validation passed (PostgreSQL validation used a placeholder URL only; no PostgreSQL server was connected).
- `npm test --workspace @mfec-crm/api -- --runInBand`: passed, 21 tests across four suites including session token hashing, login throttling, response PII redaction, request-size protection and workflow runtime/governance.
- `npm run build`: passed for Nest API and React/Vite production app on Vite 6.4.x.
- Local SQLite smoke cannot run on this workstation: Node is Windows ARM64, while the available Prisma 6 query engine is not a compatible Windows ARM64 binary. On the production Ubuntu x64 host, all seven migrations are current, idempotent seed completed, API and worker systemd services are active, the API health and frontend return HTTP 200 locally and through the public TLS domain, and admin login/session smoke passed. The independent SQLite database and pre-deploy backup both pass `PRAGMA quick_check`; only the admin is seeded, Banking write-enabled is false, and provider mode is MOCK.
- No authorized live Banking API integration calls were made; no Banking writes were attempted.

## Known limitations / next phases

- Core implementation remains foundation, not full prompt completion. Workflow designer is a basic node canvas with simple property inputs; no parallel gateways, timers, loops, subflows, SLA, notifications, full observability/retry policies, Banking operation registry or Banking action handlers. Unsupported Banking/REST actions are rejected; write execution remains disabled.
- No full dynamic form builder/version publishing, SLA/business hours, notifications, attachments, task management UI, reports, full audit viewer, data scopes, organizational hierarchy, external customer BFF/assertion adapter, or complete bilingual UI.
- PostgreSQL Prisma schema variant is present but migration/runtime/seed are not tested against a PostgreSQL server. Backup copy integrity is verified, but a restore exercise and documented recovery rehearsal remain outstanding.
- Integration config UI displays server configuration but does not edit secret profiles, encrypt stored credentials, test connection, discover/import OpenAPI, or map arbitrary JSON paths. Avoid configuring arbitrary URLs until outbound IP/hostname defense is enhanced for DNS rebinding/private network protections.
- Provider factory uses environment configuration; runtime UI connection profiles and encrypted secret-at-rest storage not yet implemented. `INTEGRATION_ENCRYPTION_KEY` is reserved but not yet used.
- Banking identity verify API returns related products and uses legacy administrator Basic profile; CRM does not yet persist verification answer but no high-assurance assertion model yet.
- Mock customers are synthetic test fixtures only and currently limited to two records.
- Manual service request approval currently requires backend ticket to transition to `PENDING_APPROVAL` then call queue endpoint; UI does not yet expose lifecycle actions or queue action. Workflow `WaitForApproval` supports explicit approved/rejected/returned result branches, but it does not automatically mutate ticket status.
- API integration key authentication is a single environment key demo stub; no client scope model, rotation or rate limit yet.
- Login attempt thresholds are database-backed, but the count-then-record implementation is not an atomic distributed limiter; validate concurrent brute-force behavior or replace it with a deployment-appropriate atomic limiter before production.
- Production deployment uses a unique random `SESSION_SECRET`, local-only API bind, the single local Nginx proxy trust hop, TLS with the issued Let’s Encrypt certificate, and the deliberately limited public health endpoint. Cloudflare DNS is proxied; if traffic reaches origin through Cloudflare, configure and maintain the trusted real-client-IP allowlist/module before using client IP for security controls. The public health endpoint does not disclose environment, Banking config, or CRM counts.
- This project makes no production compliance or regulatory readiness claim.
