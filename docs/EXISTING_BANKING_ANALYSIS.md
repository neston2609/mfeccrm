# Existing Banking System Analysis

## Inspection reference

- Repository: `https://github.com/neston2609/bankofmfec.git`
- Branch: `main`
- Inspected commit: `c2be6792134abc98df61212ab8e9f925b679bfae`
- The repository is a synthetic Mock Banking Lab; its README explicitly says it is not for production banking or credit decisions.
- No deployed API endpoint or OpenAPI document was supplied, so deployed-contract differences cannot be independently checked. The source exposes Swagger at `/docs` and `/openapi.json`.

## Files reviewed

`README.md`, root `package.json`, `prisma/schema.prisma`, `apps/api/src/controller.ts`, `apps/api/src/service.ts`, `apps/api/src/main.ts`, `apps/api/src/app.module.ts`, `apps/web/src/BankApplication.tsx`, `apps/web/src/RetailBank.tsx`, `apps/web/src/GenesysWebChat.tsx`, `docs/ARCHITECTURE.md`, `docs/DATABASE_MODEL.md`, `docs/API_SECURITY.md`, `docs/CREDIT_CARD_API.md`, `docs/GENESYS_INTEGRATION.md`, `docs/SERVICENOW_INTEGRATION.md`, `docs/DEPLOYMENT.md`, `docs/WINDOWS_DEPLOYMENT.md`, `deploy/nginx/`, `deploy/systemd/`, and the web CSS branding files.

The actual Bank source uses PostgreSQL, not the requested CRM's standalone SQLite. Customer `id` and `cif` are different fields. `idNumber` and `mobile` are not unique. The Banking search controller performs case-insensitive partial matching on ID, CIF, National ID, Thai and English name; it does not search mobile. It paginates and returns safe-ish profile fields but includes National ID unmasked. CRM must not treat these results as final identity verification.

## Authentication findings

The API middleware allows public health, docs, auth, retail, `/api/credit-card/*`, and legacy paths. Other API paths accept one of configured Genesys, ServiceNow, Google AI, UiPath API keys or a signed Core Banking session cookie. Genesys documentation names `API_KEY_GENESYS`; exact controller check exists for credit-card Basic auth in addition to middleware allowlisting.

The credit-card controller routes call `requireCreditCardBasic()` and compare against the Core Banking administrator account (`admin`) backed by stored admin password hash or `ADMIN_INITIAL_PASSWORD`. It is a compatibility-only administrator credential, not a scoped CRM integration account. CRM never sends it from a browser and all CRM writes stay disabled.

Retail routes use the Internet Banking customer cookie server-side. Do not forward that cookie to CRM.

## API inventory (source verified)

Default auth classification: `API key or signed Core Banking session` unless stated otherwise. For read routes, required permission is at least customer/product read. The Banking implementation does not expose granular permission scopes today; broad API keys are accepted. Write routes may mutate authoritative Banking records and are not executed by CRM foundation. Response descriptions below reflect returned entity/projection; error paths use Nest standard 400/401/404/409/500 variants, dependent on controller validation.

| Endpoint | Request | Response | Effects / status |
|---|---|---|---|
| `GET /api/customers/search` | `q`, `product`, `page`, `pageSize` | `{items,total,page,pageSize,totalPages}`; items include id, cif, idNumber, names, segment, KYC, relationship balance, product types | Read, partial matching. Errors: none specifically except runtime. API key/session middleware. |
| `GET /api/customers/:id` | Banking Customer.id path | Customer model | Read, 404 when absent via not-found logic. |
| `GET /api/customers/:id/360` | Customer.id | Aggregated customer/KYC/accounts/cards/loans/mobile/internet banking/payments/investments/fraud/offers/recent audit. Full deposit account numbers only when Core Banking session exists; otherwise omit. Card statements materialized lazily. | Read, 404; triggers statement materialization. |
| `GET /api/customers/:id/kyc` | Customer.id | KYC projection | Read. |
| `GET /api/customers/:id/accounts` | Customer.id | Accounts; accountNumber omitted except Core Banking session | Read. |
| `GET /api/accounts/:id` | Account.id | Account, full number only for Core Banking session | Read. |
| `GET /api/accounts/:id/transactions` | `page` | `{items,total,page,pageSize,totalPages}`; page size 20 | Read. |
| `GET /api/customers/:id/cards` | Customer.id | Cards with statement summaries; calls lazy statement generator | Read, side effect materializes synthetic closed statements. |
| `GET /api/cards/:id` | Card.id | Card entity | Read. |
| `GET /api/cards/:id/transactions` | Card.id | Transactions ordered newest first | Read. |
| `GET /api/customers/:id/loans` | Customer.id | Loan rows | Read. |
| `GET /api/customers/:id/mobile-banking` | Customer.id | MobileBanking row | Read. |
| `GET /api/customers/:id/payments` | Customer.id | Payments | Read. |
| `GET /api/customers/:id/fraud-alerts` | Customer.id | Fraud alerts | Read, sensitive restricted data. |
| `GET /api/customers/:id/offers` | Customer.id | Offers | Read. |
| `GET /api/credit-card/cards/:id/statements?cycle=YYYY-MM` | Card.id, optional cycle | Statements, newest first, lazily materialized | Read-ish side effect; Basic admin auth. 400 invalid cycle, 404 card. |
| `GET /api/credit-card/cards/:id/balance?cycle=YYYY-MM` | Card.id, optional cycle | Balance, paid/outstanding, due date/status; NO_STATEMENT response when absent | Read-ish side effect; Basic admin auth. |
| `GET /api/credit-card/cards/:id/statements/:cycle/balance` | Card.id, cycle | Same balance response | Read; Basic admin auth. |
| `GET /api/credit-card/cards/:id/transactions?date=&from=&to=` | Inclusive UTC date or range | Card transaction array | Read; Basic admin auth. 400 invalid dates. |
| `POST /api/credit-card/verify-identity` | `{nationalId|idNumber,mobile}` | `{verified,customer,products}`; safe customer excludes idNumber and syntheticId, but related profile includes banking products | Read / matching demo only; Basic admin auth, audit event. 400 missing fields. Not high-assurance identity proof. |
| `POST /api/credit-card/cards/:id/fees/:transactionId/waive` | no body | Fee-waiver result | Write; Basic admin auth, audit. No idempotency key found. |
| `POST /api/credit-card/cards/:id/waive-fee` | `{transactionId}` | Same fee-waiver result | Write; Basic admin auth, audit; no idempotency key found. |
| `POST /api/credit-card/cards/:id/replace` | optional `{reason}` | Replacement operation result | Write; Basic admin auth. Records replacement request and blocks selected card; does not establish physical delivery. |
| `POST /api/credit-card/cards/:id/block` | optional `{reason}` | Card status operation result | Write; Basic admin auth. |
| `POST /api/credit-card/cards/:id/unblock` | optional `{reason}` | Card status operation result | Write; Basic admin auth. |
| `POST /api/customers/:customerId/internet-banking/reset-password` | no body | `{reference,credential,temporaryPassword}` | Write; Core Banking administrator session (not API key); high risk. CRM must never retain/log returned secret; route excluded from connector. |
| `PATCH /api/customers/:id/profile` | profile fields incl names, DOB, national ID, contact data | Updated customer | Write; controller validates names/date/name duplicates; API key/session; no idempotency. |
| `PATCH /api/genesys/customers/:customerId/loans/:loanNumber/interest` | `{annualInterestRate,reason}` | previous/new rate, effective time, audit reference | Write; API key/session; source Genesys integration docs call this secured write but no role scope guard visible. |
| `PATCH /api/mobile/:customerId/status` | status body (source-defined) | updated mobile status | Write; API key/session. |
| `POST /api/credit-card/statements/history` | proposed `{mobile,cardLast4,monthsBack}` | Not implemented | **Not found** in inspected controller or local source search. Do not call/claim support. Existing per-card statements and transactions are available. |

`GET /api/customers/:id/accounts` plus Customer 360 and the credit-card read routes are wired in CRM provider. CRM profile redaction masks ID/contact before presenting the response. Credit-card read routes use the Basic-auth compatibility profile in this phase.

### Idempotency and outcomes

No general idempotency header middleware was found in the inspected controllers. Statement payments use transactions/conflict logic and detect already-paid state, but that behavior is not a reusable external idempotency contract. Credit-card write endpoints are not safe for blind retries. Unknown status must become reconciliation/manual fulfillment. CRM foundation disables all Banking writes.

### Documentation/source differences

- Repository prompt called for `apps/web/src/BankApplication.tsx` and other source artifacts; those files exist. The project is a monorepo with API routes carrying `/api` prefix inside controller decorators; middleware and proxy paths are part of contract.
- Credit-card API docs broadly match routes found. Minor discrepancy: the doc table says `POST /api/card-statements/:statementId/unpay` while controller route found is `POST /api/card-statements/:id/unpay` (parameter name has no URL semantic difference).
- The `/api/credit-card/statements/history` extension supplied in the implementation brief is absent from source and repository-wide search.
- No deployed OpenAPI endpoint was tested; localhost/shared API access was not provided.

## Companion changes recommended (not applied)

Implement a dedicated CRM API client with granular scopes and per-customer field masking; protect search exact-match selection and phone lookup; replace credit-card admin Basic authentication with scoped client credentials; add request validation/DTOs consistently; add idempotency keys and operation status lookup for writes; add customer lifecycle webhooks; review deletion semantics because Banking deletes customer and cascades/cleans data; keep Internet Banking session behind its existing BFF. See `docs/BANKING_COMPANION_CHANGES.md`.
