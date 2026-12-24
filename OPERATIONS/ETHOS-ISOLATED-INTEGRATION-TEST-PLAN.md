# Pinaki Ethos isolated payment integration test plan

## Scope
Validate only the server-to-server test-intent bridge. No real-money checkout, provider success simulation, token credit or production entitlement activation is in scope.

## Required isolated environment
- Ethos preview deployment connected to a non-production Clerk instance.
- Isolated Pinaki Payments Worker and D1 database.
- Test merchant with a test-only API key.
- Server-side environment variables: `PINAKI_PAYMENTS_API_URL` and `PINAKI_PAYMENTS_API_KEY`.
- No live provider credentials and no production user/customer data.

## Test cases
1. Unauthenticated request is rejected.
2. Unsupported token pack is rejected before contacting Pinaki Payments.
3. Invalid operation ID is rejected.
4. Missing API URL or test key fails closed.
5. A non-`pp_test_` key is rejected.
6. Valid test request creates one intent in `created` state.
7. Intent amount is derived from the server-side token-pack table, never client-supplied price.
8. Response mismatch in amount, currency, external reference, status or test-mode flag is rejected.
9. Repeating an operation ID returns the same intent through upstream idempotency.
10. Reusing the operation ID with changed pack details returns HTTP 409.
11. Merchant A cannot read Merchant B's intent.
12. Revoked test key is rejected.
13. Network timeout and malformed upstream JSON fail closed.
14. No test response changes token balance or grants paid entitlements.
15. Logs and error responses do not disclose API keys or upstream response bodies.

## Evidence
Capture redacted request IDs, HTTP status codes, test intent IDs, test run commit SHA and pass/fail results. Never capture bearer tokens or customer payment details.

## Exit criteria
All cases pass in the isolated environment, the migration has been independently tested in staging, and the operator has confirmed that no live payment provider is connected. Passing this plan is not approval for production deployment.
