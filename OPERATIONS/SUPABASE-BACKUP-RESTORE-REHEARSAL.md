# Supabase isolated backup and restore rehearsal

This runbook is for an isolated staging project only. Do not point restore commands at production.

## Preconditions
- The project owner has explicitly authorised access.
- Create a separate, empty Supabase staging project.
- Obtain database connection strings through the Supabase dashboard or approved secret manager.
- Keep connection strings out of shell history, chat, GitHub, logs and committed files.
- Confirm the target host/project reference before every command.

## 1. Create a logical backup

Use a current PostgreSQL client compatible with the Supabase database version.

```bash
umask 077
pg_dump --format=custom --no-owner --no-acl "$SOURCE_DATABASE_URL" --file="pinaki-ethos-staging.dump"
```

Record the backup timestamp, source project reference, PostgreSQL client version and file size in the private operations record. Do not commit the dump to Git.

## 2. Verify the backup file

```bash
pg_restore --list "pinaki-ethos-staging.dump" > /tmp/pinaki-ethos-backup-contents.txt
test -s /tmp/pinaki-ethos-backup-contents.txt
shasum -a 256 "pinaki-ethos-staging.dump"
```

A readable archive listing and recorded checksum are necessary checks, not proof that restore works.

## 3. Restore only into the isolated staging project

Confirm the staging host and project reference independently. The target must be empty or explicitly disposable.

```bash
pg_restore --no-owner --no-acl --exit-on-error --dbname="$STAGING_DATABASE_URL" "pinaki-ethos-staging.dump"
```

Do not add `--clean` to a command unless the target has been positively confirmed as disposable and the project owner has approved destructive replacement.

## 4. Verify restored data and application behavior
- Compare schema/table inventory with the source inventory.
- Check row counts for the relevant token-account and transaction tables.
- Confirm required RPC functions and grants.
- Run `supabase/tests/payment_reference_registry.sql` only after the registry migration exists in staging.
- Run the Ethos test suite and manually verify sign-in, token balance reads, pending payment request submission, duplicate reference rejection, approval and rejection.
- Confirm test requests do not create real payments or live entitlements.

## 5. Record the rehearsal
Record source and target project references, backup checksum, start/end times, restore exit status, schema comparison, test results and any deviations. Redact hostnames and all credentials from shared records.

## Recovery rule
If restore fails, stop. Preserve the source backup, logs and staging target for investigation. Never attempt an unplanned production restore as a shortcut.
