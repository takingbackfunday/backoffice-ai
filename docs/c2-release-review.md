# C2 release review: schema, retention, and account erasure

**Status:** Retention policy selected and implemented behind the default-off C2 flag. This checklist does not authorize production changes. See the [C2 design](sdd-mcp-ledger-change-sets.md) and [finance MCP contract](finance-mcp.md#approved-ledger-change-sets-c2).

## Schema review

An offline Prisma diff from `main` to [PR #1](https://github.com/takingbackfunday/backoffice-ai/pull/1) produces only:

- `CREATE TYPE "LedgerChangeSetState"` with `PENDING`, `APPLIED`, and `DISCARDED`.
- `CREATE TABLE "LedgerChangeSet"` with a UUID primary key, JSONB snapshot and a required `purgeAt` deadline. It has no foreign keys to live ledger records.
- `CREATE TABLE "RetiredLedgerChangeSetRequest"` with only `(userId, requestId)` as its primary key.
- Indexes on `LedgerChangeSet` for `(userId, createdAt)` and `(purgeAt, id)`, and a unique index for `(userId, requestId)`.

Against `main` there is no change to an existing table, no backfill, and no data rewrite. The schema and behavior were tested on disposable PostgreSQL; no production database was inspected or changed. If the earlier C2 schema is already present in an environment, stop and review a separate migration for that starting point. When authorized, the operator should verify the intended target and current schema, apply only the reviewed additive DDL in one transaction, and verify the resulting objects. Do not use a blanket production schema push. If the migration fails, stop; after rollout, roll back behavior by disabling C2, not by dropping its audit history.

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

## Promotion gates

1. Approve the additive DDL and the retention/account-erasure policy. Keep the release PR unmerged until production schema work and deployment are explicitly authorized.
2. Apply and verify the approved additive change, then merge and deploy with `MCP_FINANCE_CHANGE_SETS_ENABLED` unset. Verify C1 reads work and the C2 tools are absent. A push to `main` triggers Fly.io deployment.
3. Verify proposal, owner approval/discard, status, and retention/erasure on designated test accounts in an isolated deployment with C2 enabled. The production read-only OAuth smoke test is not evidence of C2 approval. Authorize general production enablement separately.
