# Pinaki Payments pre-launch checklist

This checklist separates source work from actions that require external accounts, approved credentials, or deployment approval.

| Item | Current state |
|---|---|
| Server-only Pinaki Payments test-intent bridge | Implemented in source; test key and merchant access not yet supplied |
| Trusted token-pack pricing | Implemented server-side |
| Per-user idempotency key | Implemented |
| Browser-to-provider secret exposure | Prevented; key is read only by the Ethos server |
| Test-mode-only enforcement | Implemented; bridge rejects keys not prefixed `pp_test_` |
| UPI reference normalization and uniqueness | Implemented in source; requires the new Supabase migration |
| Duplicate reference review status | Implemented in source; legacy requests may not have registry rows |
| Automated source tests | Passing in GitHub Actions |
| Supabase backup and restore rehearsal | Runbook added; rehearsal still requires authorised isolated database access |
| Pinaki Payments merchant test key | Blocked on merchant setup and key issuance |
| Provider-native checkout and webhook adapter | Contract and acceptance criteria documented; implementation blocked on provider selection and sandbox credentials |
| Provider status retrieval, refunds and reconciliation | Blocked on provider API access |
| Production UPI processing | Not enabled; requires eligible onboarding and provider approval |

## Supporting runbooks and test assets

- `OPERATIONS/SUPABASE-BACKUP-RESTORE-REHEARSAL.md` — isolated backup, checksum, restore and verification procedure.
- `supabase/tests/payment_reference_registry.sql` — transactional SQL checks for unique claims and terminal status transitions; run only in staging after migration.
- `OPERATIONS/TEST-MERCHANT-PROVISIONING.md` — test merchant and least-privilege API key procedure.
- `OPERATIONS/ETHOS-ISOLATED-INTEGRATION-TEST-PLAN.md` — server-to-server test bridge acceptance cases.
- `supabase/rollback/202612090001_payment_reference_claims.rollback.sql` — guarded rollback that refuses to drop a registry containing claims.

## Release sequence

1. Review and merge the source PRs only after code review.
2. Take a verified Supabase backup and rehearse restore in an isolated project.
3. Apply `202612090001_payment_reference_claims.sql` to the intended Supabase environment through the approved migration process.
4. Provision a test merchant and test API key in Pinaki Payments.
5. Configure the Ethos server-only test environment variables in a preview environment.
6. Deploy to preview only after explicit approval, then test auth, origin enforcement, idempotency, merchant isolation and failure paths.
7. Select an eligible payment provider and implement its native adapter, webhook verification, status lookup, refunds and reconciliation.
8. Complete provider and adult-led merchant onboarding before any live-payment deployment.

No step in this document authorizes deployment. No real payment should be accepted through the test-intent bridge.
