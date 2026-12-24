# Pinaki Payments test merchant provisioning

This is an operator runbook for a non-production test merchant. It does not create an account or issue credentials by itself.

## Preconditions
- Use an isolated Pinaki Payments staging Worker and isolated D1 database.
- Confirm the Worker is configured for test mode and has no live provider credentials.
- The account owner or authorised adult operator must perform merchant provisioning.
- Do not use real customer data or real payment references.

## Provisioning
1. Sign in to the management console using an authorised administrator account.
2. Create a clearly labelled test merchant, for example `Pinaki Ethos Staging`.
3. Keep its status closed until the operator has reviewed its details.
4. Activate it only in the isolated staging environment.
5. Issue a test API key with only the required scopes: `payments:create` and `payments:read`.
6. Copy the one-time secret directly into the approved staging secret manager. Never put it in browser code, GitHub, screenshots, issue comments or chat.
7. Confirm the database stores only the key hash. Record the key ID, merchant ID, scopes, environment and owner in a private access register. Never record the full key.
8. Configure the Ethos server-side preview environment with the staging API URL and test key.
9. Create a test intent and verify it remains `created`, carries `testMode: true`, and cannot credit tokens or transition to paid without a verified provider event.
10. Revoke the key after the rehearsal and verify the bridge receives an authentication failure.

## Acceptance criteria
- Merchant A cannot retrieve Merchant B's payment intents.
- Missing, revoked, malformed and insufficient-scope keys are rejected.
- Repeated idempotency keys return the same intent for the same payload.
- Reusing an idempotency key with changed values returns HTTP 409.
- Test intents never claim that funds were collected.
- No merchant secret is returned after its one-time display.

If an isolated staging Worker/database is not available, stop at the documentation stage. Do not create a test merchant in a production database just to complete this checklist.
