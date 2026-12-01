# Genesys Cloud CX CRM Data Actions (Initial Contract)

These CRM endpoints are API-first examples; they have not been exercised against an authorized Genesys tenant. The current interaction-create route is implemented; the other operations remain a contract backlog.

## Create an interaction

`POST /api/integrations/genesys/interactions`

Headers:

```http
X-API-Key: <dedicated CRM integration key>
X-Correlation-ID: <Genesys conversation correlation id>
X-Genesys-Conversation-ID: <conversation id>
Content-Type: application/json
```

Request:

```json
{
  "subject": "Card fee inquiry",
  "summary": "Customer contacted support regarding a posted fee.",
  "channel": "VOICE",
  "direction": "INBOUND",
  "conversationId": "conversation-123",
  "contactReason": "CREDIT_CARD_FEE"
}
```

Response is the CRM `Ticket` + `Interaction` with generated `INT-YYYY-000001` number. No National ID is accepted or returned by this example. The route uses the same backend ticket creation logic and does not grant Banking write authority.

## Future operations

Recommended scoped operations: lookup by exact CIF, get customer service summary, link conversation ID, add sanitized conversation summary/wrap-up, update/complete interaction, create request/case/dispute, ticket status and open tickets. Add per-client scopes, rate limits, key rotation, customer PII minimization and interaction ownership authorization before enabling each operation. Do not put keys or raw Banking cookies in Architect variables.
