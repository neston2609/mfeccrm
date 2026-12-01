# Proposed Bank of MFEC Companion Changes

This is a proposed plan only. No Banking repository source, infrastructure, credential, or data was changed.

## Minimum safe integration increments

1. Add dedicated server-side CRM client credential configuration, e.g. `API_KEY_CRM`, `CRM_BASE_URL`, `CRM_INTEGRATION_ENABLED=false`, and rotateable hashed secrets. Do not authorize CRM by reusing Genesys or administrator credentials.
2. Add scopes for customer lookup, masked customer view, product reads, and explicitly approved individual write operations. Reject unknown/unscoped operations.
3. Provide exact-match customer resolution by an explicitly selected key, returning ambiguous results as a list. Do not use first partial match.
4. Mask National ID/contact/account data by default and authorize higher sensitivity fields separately. Existing `/api/customers/search` response currently includes National ID.
5. Add scoped authentication to `/api/credit-card/*` instead of admin Basic Authentication. Keep the Basic profile only for authorized demo compatibility.
6. Add idempotency key storage and operation status inquiry before enabling Banking write fulfillment. Return `ACCEPTED`, `SUCCEEDED`, `FAILED`, or `UNKNOWN` explicitly. Do not retry unknown writes.
7. Add customer lifecycle webhooks (deleted/merged/CIF changed) with signed event envelope and replay protection; never silently reassign CRM history.
8. For Internet Banking self-service, prefer Banking Backend-for-Frontend proxy or short-lived signed audience-restricted identity assertion. Do not share `mfecbank_session` cookie with CRM.
9. Optionally add a statement history query accepting verified customer/card context server-side; currently absent. Prefer card ID with explicit ownership validation over phone/card-last-4 matching.
10. Ensure DTO validation, rate limits, correlation propagation and backward compatibility with Genesys, ServiceNow, Google AI, UiPath, and retail API clients.

## Suggested rollout

- Maintain legacy integrations while adding new credential guard in parallel.
- Pilot read scopes in an isolated synthetic environment.
- Run exact-match and data-masking compatibility tests.
- Enable one low-risk write only after idempotency/status lookup and Maker-Checker contract are available.
- Keep all CRM mutating tests on mocked or isolated data; never execute against a shared environment without explicit owner approval.
