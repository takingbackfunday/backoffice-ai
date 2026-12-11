# C2 release review: schema, retention, and account erasure

**Status:** Retention policy selected and implemented behind the default-off C2 flag. This checklist does not authorize production changes. See the [C2 design](sdd-mcp-ledger-change-sets.md) and [finance MCP contract](finance-mcp.md#approved-ledger-change-sets-c2).

## Schema review

An offline Prisma diff from `main` to [PR #1](https://github.com/takingbackfunday/backoffice-ai/pull/1) produces only:

- `CREATE TYPE "LedgerChangeSetState"` with `PENDING`, `APPLIED`, and `DISCARDED`.
- `CREATE TABLE "LedgerChangeSet"` with a UUID primary key, JSONB snapshot and a required `purgeAt` deadline. It has no foreign keys to live ledger records.
- `CREATE TABLE "RetiredLedgerChangeSetRequest"` with only `(userId, requestId)` as its primary key.
- Indexes on `LedgerChangeSet` for `(userId, createdAt)` and `(purgeAt, id)`, and a unique index for `(userId, requestId)`.

The exact [additive SQL for review](sql/c2-ledger-change-sets.sql) matches the offline Prisma diff with the objects qualified to `public`. There is no change to an existing table, no backfill, and no data rewrite. In local rehearsal, the exact file applied in one transaction to a disposable PostgreSQL database initialized from `main` (`93e4c98`); Prisma reported no remaining schema diff and all 27 ledger integration tests passed against the result. No production database was inspected or changed. Do not use a blanket production schema push or run this file against an earlier C2 schema.

## Retention and account erasure

Approval still expires after 30 minutes. A snapshot holds transaction and account IDs, dates, amounts, labels, before/after values and owner/approver IDs. Full descriptions, bank credentials, and OAuth tokens are not stored in the snapshot. The Clerk webhook still handles `user.created` only; deleting a Clerk identity is not a substitute for running verified erasure.

**Selected policy:**

| Record | Proposed treatment |
| --- | --- |
| Expired or discarded proposal | Purge the snapshot 30 days after expiry or discard. |
| Applied proposal | Keep the owner-visible audit receipt for 12 calendar months from application (UTC; Feb 29 clamps to Feb 28 the following year), then purge the snapshot. Confirm this period satisfies the product's accounting, privacy, and legal-hold requirements before enablement. |
| Retired request ID | Keep only an owner-scoped request marker, without ledger data, until account erasure. A retry against a retired ID must not create another proposal. Return an explicit retired result and document the finite period for retrieving a receipt. Do not silently weaken idempotency by deleting the only record of the request ID. |
| Verified account erasure | Include all C2 snapshots and request markers in the erasure workflow. Revoke access and let in-flight writes drain before purging, verify no C2 records remain for that owner, and record completion without copying snapshot data. Document backup expiry and how erasures are reapplied on restore. Handle any approved retention exception separately. |

### Operator workflow

- **Routine purge:** Schedule `pnpm ledger:retention retire-due` on an approved operator runner, using an explicitly supplied `C2_RETENTION_DATABASE_URL` from its secret store. Each call processes at most 100 due snapshots and reports only `{ retired, mayHaveMore }`. Run more batches while `mayHaveMore` is true, with a cap per run and a follow-up if a backlog remains. Fail or alert on errors, and monitor missed runs and backlog; the application hides overdue receipts at their deadline even before the job physically purges them. Keep purge running if C2 is disabled after use. This repository does not yet configure a production schedule.
- **Verified erasure:** Follow the account-erasure ticket. Confirm the request and exact Clerk owner ID, revoke access, and wait for in-flight C2 requests to finish before running `pnpm ledger:retention erase-owner <Clerk-ID> --confirm-owner=<same-ID> --access-revoked-and-drained` against the reviewed target. The final flag is an operator attestation, not an automated Clerk check. The command deletes and verifies that owner's C2 snapshots and markers in one transaction, reports only counts, and can be retried. It does not erase other Backoffice data. Record verification and completion in the ticket, without copying snapshot data.
- **Before activation:** Assign an owner to the job and erasure workflow, rehearse both in an isolated environment, and document backup expiry, restore-time erasure replay, and any approved retention exceptions. There is no MCP cleanup tool or configured Clerk deletion callback.

## Release checklist (C1 live, C2 off)

1. Keep [PR #1](https://github.com/takingbackfunday/backoffice-ai/pull/1) draft. Check full CI and the capability check on the candidate head; Fly deployment should be skipped on the PR. If the base or schema changes, regenerate the offline diff and review it again. Record the reviewed commit, SQL, and the explicit authorizations for production DDL and for merge (which triggers Fly.io deployment). Reviewing this checklist does not grant either authorization.
2. **After DDL authorization**, verify that the approved direct Neon endpoint maps to the same production project, branch, and database used by Fly app `backoffice-ai`. Check `SELECT current_database(), current_user, current_schema();` and `SHOW search_path;` on the connection; the SQL assumes `public`. Use an approved operator connection from a secret store; do not echo credentials or use a local `.env` as the target. Use read-only schema introspection to compare against the reviewed `main` baseline. Stop on unexpected drift, including any existing C2 table, type, or index name in `public`. Verify the DDL role and the plan for application-role access to the new objects before proceeding. If the plan needs grants outside the reviewed file, stop and review them separately.
3. Apply only the reviewed SQL in one transaction. For example, with `c2-approved-production` being an operator-provisioned and verified libpq service:

   ```sh
   PGSERVICE=c2-approved-production psql -X -v ON_ERROR_STOP=1 --single-transaction \
     -f docs/sql/c2-ledger-change-sets.sql
   ```

   Do not run `prisma db push`. If execution fails or commit is uncertain, stop and inspect the schema before considering any retry. Reconnect to the verified target and compare `\dT+ public."LedgerChangeSetState"`, `\d+ public."LedgerChangeSet"`, and `\d+ public."RetiredLedgerChangeSetRequest"` to the file: enum order, types/nullability/defaults, both primary keys, the three explicit indexes, and no ledger foreign keys. Verify the new tables are empty and confirm the application role has the expected access without writing a test row. If anything differs, do not merge.
4. **After merge/deploy authorization**, verify `MCP_FINANCE_CHANGE_SETS_ENABLED` is unset in the effective and staged Fly configuration; the absence of a line in `fly.toml` does not rule out a runtime secret. Mark the reviewed PR ready and merge only the checked commit. Watch the `main` Fly workflow and verify the app health endpoint and anonymous MCP OAuth challenge/metadata.
5. With a designated owner and existing `finance:read` OAuth access, refresh tool discovery. Confirm both `propose_transaction_change_set` and `get_transaction_change_set` are absent. Exercise signed currency/amount bounds on `list_transactions` and `summarize_transactions`, `list_import_batches` for an owned account, and `preview_categorization_rule` for a bounded test scope. Check the expected results, not only HTTP success. Record check outcomes without tokens, IDs, or ledger details. Do not use a production write as a smoke test. If verification fails, stop promotion and agree on an application rollback with the operator; leave the additive objects intact.

## Separate C2 enablement gates

- Rehearse proposal → owner review → apply → status, and proposal → owner review → discard → status, in an isolated deployment with designated test accounts. Verify the review matches the exact patch, apply changes only the approved rows, discard writes nothing to the ledger, and stale/expired reviews do not apply. Exercise the real OAuth/client and browser handoff; the existing read-only production OAuth smoke test did not cover C2.
- Rehearse expiry and terminal receipt retention, marker-only retirement (including a retry that cannot recreate a proposal), and verified owner erasure covering both tables. Assign an operator, configure and monitor the cleanup schedule on an approved runner, and document backup expiry, restore-time erasure replay before reopening access, and any approved retention exceptions. Do not assume Clerk deletion runs this process.
- Seek separate authorization before setting `MCP_FINANCE_CHANGE_SETS_ENABLED=1` in production. If C2 must be rolled back after activation, disable it and keep retention running; do not drop audit history.

## Backup expiry and restore-time erasure replay

Live-database erasure (below) removes C2 snapshots and request markers from the primary database only. Copies inside Neon backups/PITR points persist until the backup window expires; backup access is restricted to the operator, and that residual retention is the documented exception to verified erasure. Before activation, confirm the project's point-in-time-recovery window in the Neon console (it depends on the plan) and record the window and the date checked in this document.

If the database is ever restored to a point *before* a completed erasure, the erased records come back with the restore. Before the application is pointed at the restored database or access is reopened:

1. Keep access revoked and stop in-flight writes (same precondition as erasure itself).
2. From the erasure tickets/log kept **outside** the database (owner ID, date, ticket reference — never snapshot data), list every owner erased after the restore point.
3. Replay each erasure against the restored database, verifying zero rows remain for that owner after each:
   - C2 change sets: `pnpm ledger:retention erase-owner <Clerk-ID> --confirm-owner=<same-ID> --access-revoked-and-drained` with `C2_RETENTION_DATABASE_URL` for the restored target (deletes `LedgerChangeSet` snapshots and `RetiredLedgerChangeSetRequest` markers in one transaction; idempotent).
   - Tax intake profiles: the manual `DELETE` + count verification in [the finance MCP contract](finance-mcp.md#approved-ledger-change-sets-c2) operator-erasure note.
   - Allocation batches: snapshots retire on their own deadlines via `retire-allocations-due` (scheduled alongside `retire-due` in `.github/workflows/ledger-retention.yml`), but the CLI has no allocation-batch `erase-owner` today; a verified-erasure request must therefore also delete that owner's `AllocationBatch`/`RetiredAllocationBatchRequest` rows manually in the ticket transaction scope and verify zero remain, or accept and record the retention-until-deadline exception explicitly. Closing that gap in the CLI is follow-up work, not a reason to silently skip it.
4. Only then reopen access. Resurrected snapshots that were *not* erased (ordinary history from before the restore point) age out normally through `retire-due`/`retire-allocations-due`.

## Rehearsal record — 2026-12-11 (local, disposable PostgreSQL)

Operator-workflow rehearsal against a throwaway loopback PostgreSQL database (schema via `prisma db push`); no production database was inspected or changed for this rehearsal, and no flag was set anywhere. Service-level scenarios (propose → review → apply/discard atomicity, stale and expired rejection, concurrent apply/discard arbitration, retention deadlines, owner-scoped erasure) are covered by `pnpm test:ledger-postgres` (31 tests, passing). This rehearsal additionally exercised the CLI in `scripts/ledger-change-set-retention.ts` end to end:

- Guardrails refuse correctly: missing `C2_RETENTION_DATABASE_URL` (explicit error, no fallback), mismatched `--confirm-owner`, missing `--access-revoked-and-drained`, malformed Clerk ID, and unknown subcommand all exit non-zero with operator-safe messages only.
- `retire-due` with nothing due returns `{"retired":0,"mayHaveMore":false}`; after backdating one pending and one applied proposal past their deadlines it returned `{"retired":2,"mayHaveMore":false}`, converted both to request markers without changing ledger rows (the applied category change persisted), and a re-proposal reusing a retired `requestId` was rejected with status 410 instead of recreating a proposal. A second run retired 0.
- `erase-owner <id> --confirm-owner=<same id> --access-revoked-and-drained` deleted only that owner's records (`{"snapshots":0,"markers":2}` for the rehearsal owner whose snapshots had already been retired), left a second owner's pending snapshot untouched, and a retry returned zero counts.
- `retire-allocations-due` runs cleanly against the same target.

Still outstanding before activation (unchanged): the real OAuth/client and browser-handoff rehearsal in an isolated deployment with designated test accounts (including MCP-layer resolve when `MCP_DIRECT_APPROVAL_ENABLED` is used) — see [the rehearsal runbook](c2-rehearsal-runbook.md); assigning a retention operator and configuring/monitoring the `retire-due` schedule on an approved runner with a secret-supplied `C2_RETENTION_DATABASE_URL` (GitHub Actions workflow added in `.github/workflows/ledger-retention.yml`; the repository secret still needs to be provisioned by the operator); documenting backup expiry and restore-time erasure replay (see the section above); and separate authorization to set `MCP_FINANCE_CHANGE_SETS_ENABLED=1`.
