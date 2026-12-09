# Payment reference registry migration

The payment request API now requires the unique reference registry introduced by:

`supabase/migrations/202612090001_payment_reference_claims.sql`

## Before enabling the updated API

1. Take and verify a Supabase backup.
2. Apply the migration through the approved Supabase migration workflow in a controlled maintenance window.
3. Confirm the table, unique constraints, RPC functions and service-role grants exist.
4. Run the isolated tests in this repository.
5. Review the guarded rollback at `supabase/rollback/202612090001_payment_reference_claims.rollback.sql`. It refuses to drop a registry containing claims.
6. Only then deploy the matching Ethos API code.

Do not apply this migration from a local development session to production without the project owner's approval. The source change intentionally fails closed with HTTP 503 if the registry RPC is unavailable.

## What the registry does

- Stores only a SHA-256 digest of the normalized transaction reference, not the raw UPI reference.
- Enforces one claim per digest at the database level, preventing simultaneous submissions from claiming the same reference.
- Associates each claim with a Clerk user ID and payment request ID.
- Tracks pending, approved and rejected review status.
- Keeps rejected references reserved so the same transaction cannot be reused for another account.

## Legacy records

Existing UPI requests are still stored in Clerk private metadata. The API retains its cross-account scan to detect duplicates among those older records. The new database constraint protects new requests after the migration and updated API are both active.

Legacy requests created before this migration do not have registry rows. Their review can still credit tokens through the existing idempotent `pe_credit_purchase` RPC; the response exposes `referenceRegistrySynced: false` if the legacy record has no registry entry.

## Rollback

The rollback script is intentionally conservative. Revert the application code first, take a fresh backup, and run the rollback only if the registry contains zero claims. If claims exist, preserve the table and roll back application code only. Never delete payment-reference evidence to force a migration rollback.

## Failure recovery

If the registry claim succeeds but the subsequent Clerk metadata write fails, the digest remains reserved. This is intentional fail-safe behavior. An administrator must reconcile the claim against the user's payment request before any manual correction. Never delete a claim merely to allow a reference to be submitted again.
