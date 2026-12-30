# Database migrations & SQL guards

Stage A M6 establishes tracked Prisma migrations for durable schema changes. Manual
`docs/sql/*.sql` views/functions/triggers remain separate and are applied by
`pnpm db:guards`.

## Ownership

- **`prisma/migrations/` (Prisma Migrate)** owns schema DDL (tables, columns, enums,
  indexes, constraints). Apply with `pnpm db:migrate:deploy` (`prisma migrate deploy`)
  or `prisma migrate dev` locally; never use `db push` against production.
- **`docs/sql/` + `pnpm db:guards`** owns idempotent DB-side guards:
  - `ledger-line-view.sql` — `"LedgerLine"` view (raw-SQL/pivot parity).
  - `period-lock-guard.sql` — owner resolution + period lock triggers, including
    `Invoice`/`InvoicePayment` with field-change exemptions.
  - `split-sum-guard.sql` — deferred Σ split sum constraint triggers.
  - `source-statement-guard.sql` — evidence validation, immutability and owner purge.
  `scripts/apply-sql-guards.mjs` reapplies the guards and verifies the view,
  guard functions and key triggers exist.
- **Role grants**: use the direct migration owner's `DIRECT_URL`. `pnpm db:guards`
  runs `source-statement-roles.sql` **then** `app-baseline-grants.sql` when both
  logins and both evidence tables exist. It commits the view rebuild, guards,
  checks and grants together, separately from migrations. Neither login, or
  both logins before either table, logs a skip; one login or one table fails.
  Require the **synced grants** result for cutover. Classify new public relations
  in the baseline policy; unclassified objects stop the role rehearsal in CI.
  See [the operator runbook](source-statement-roles.md) for verification and rollback.
- **Disposable CI databases** may keep `prisma db push` + `pnpm db:guards` for speed;
  CI also rehearses `pnpm db:migrate:deploy` on a fresh database.

## Migration history

1. `20261214000000_baseline` — generated from `prisma/schema.prisma` with
   `prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script`.
   `prisma/migrations/invoice-first/migrate.ts` was a non-standard data script and
   moved to `prisma/legacy-migrations/invoice-first.ts`.
2. `20261214000100_user_preference_business_type` — additive: creates the
   `BusinessType` enum and nullable `UserPreference.businessType`, then backfills only
   explicit/compatible legacy `data.businessType` values (`personal`, `property`,
   `freelance`) whose project history isn't conflicting. Missing/unknown/`both`/
   conflicting owners stay `NULL` and must choose; no categories are reseeded and no
   history moves.
3. `20261215000100_review_assignments` — adds four review tables, three enums and
   nullable reversal metadata for `InvoicePayment` and `SecurityDepositEvent`. The
   unique transaction links remain in place. No data backfill, role changes or
   account migration. Rehearsed from the baseline on disposable PostgreSQL on
   2026-12-15 with guards and SQL validation. **Applied to production on
   2026-12-15** via Neon temp-branch rehearsal and `complete_database_migration`;
   `_prisma_migrations` row recorded.
4. `20261215000200_review_evidence_versions` — additive Stage B evidence versions:
   saves an explicit overlap flag for new imports, a per-item evidence version and
   a completion fingerprint; makes no historical classification. **Applied to
   production on 2026-12-15** via Neon temp-branch rehearsal and
   `complete_database_migration`; `_prisma_migrations` row recorded.
5. `20261216000100_assignment_batch` — additive Stage C C5a enum values
   `ASSIGNMENT_BATCH_APPLY` and `ASSIGNMENT_BATCH_REVERSE` on `ReviewActionType`.
   No table, column or data change. Applied on disposable `stagec_test` on
   2026-12-16 with guards, then **applied to production on 2026-12-16** via Neon
   temp-branch rehearsal (`br-royal-hat-alyqkeyr`) and
   `complete_database_migration(apply_changes=true)`; `_prisma_migrations` row
   recorded (checksum `2c6d50a6…c318ec1f`). `REVIEW_BROAD_BATCH_ENABLED=1` was set
   after the deploy to Fly v369; guard scripts were not reapplied (25 triggers
   verified intact).
6. `20261217000100_statement_interval_coverage` — additive Stage C C2 (HA-F8
   full) evidence table: `ImportStatementHeader` only (one row per
   `ImportBatch` via a unique index on `importBatchId`, FK `ON DELETE
   CASCADE`). Rehearsed on disposable `stagec_test`, then **applied to
   production on 2026-12-18** (all 7 migrations finished at
   `2026-12-18 08:25:04.541689 UTC`; `_prisma_migrations` row recorded,
   checksum `3e31dd6d90ac2c30495eebf6edcbe7a816ae78ebbec520f553e71b930202f05d`).
   Owner decision 2026-12-17 (DROP): the `owner-confirmed` tier was dropped
   from v1; the `OwnerCoverageConfirmation` model + its `CREATE TABLE`/indexes
   were removed from `prisma/schema.prisma` and this migration before it was
   applied to production (that table exists only in git history / local stash,
   never in prod). Four tiers ship in v1 (`observed`, `source-declared`,
   `reconciled`, `mismatched`); the `reconciled` tier covers genuine `TaxClose`
   `OWNER_ATTESTED` attestation. A future owner-confirmed tier can be re-added
   as a new migration. See `docs/stage-c.md` C2 owner decision. The migration
   intentionally excludes the C1 blocks (`MonitorType`, `MonitorStatus`,
   `ProactiveMonitor`, `MonitorFinding`) that also sit in `prisma/schema.prisma`
   from another workstream; those are covered by C1 migration
   `20261217000200_proactive_monitors` (item 7 below).
7. `20261217000200_proactive_monitors` — additive Stage C C1 (HA-P1–P6,
   HA-D4) proactive monitoring & cadence: `MonitorType` / `MonitorStatus`
   enums plus `ProactiveMonitor` / `MonitorFinding` tables. No data backfill,
   role changes or account migration. Rehearsed on disposable `stagec_test`,
   then **applied to production on 2026-12-18** (same finished timestamp as
   item 6 above; `_prisma_migrations` row recorded, checksum
   `8746a157a464f51e157bd57153cba017c28bc3a128490b05fc0fb6d97d03b809`).

8. `20261218000100_saved_rule_receipts` — additive MCP rule idempotency
   receipts. Rehearsed on fresh disposable `saved_rules_test` (zero Prisma
   diff; SQL guards verified) and Neon temporary branch `br-fancy-heart-al9j8ywp`.
   **Applied to production on 2026-12-18** via `complete_database_migration`;
   verified eight finished migrations, ten receipt columns and three indexes
   including the unique owner/request key. Checksum
   `9ddb1e71e42ca82f978c91b95046b45847f402b0dd58c931b05bb4374ab72ad6`.
   Enabled `MCP_SAVED_RULES_ENABLED=1` on Fly v388 after verification.
9. `20261221000100_add_project_fks` — Task 2.2 of
   `docs/specs/sdd-project-canonicalization.md`. Adds 10 FKs on loose scalar
   tables referencing `"Project"("id")` using `NOT VALID` →
   `VALIDATE CONSTRAINT`, plus 5 missing indexes. A read-only production
   orphan audit (Neon MCP on `steep-frost-95906057` /
   `br-lingering-tooth-aln5sbf3`) found 0 orphans across all 13 checks
   (`RuleSuggestion.workspaceId`: 4/160 non-null,
   `AllocationSet.derivedWorkspaceId`: 1/1 non-null, `TaxClose`: 0/1,
   `AllocationLine`: 0/1, remaining tables/arrays: 0 rows). **Applied to
   production on 2026-12-21** (owner-approved) with item 10 below; checksum
   `658da0a55add2a00bf71a67d7f9e0666fc0b4ed76d7e0a7af3dfb5406f003619`.
10. `20261221000200_rename_workspace_columns` — Task 2.3 Option A of
    `docs/specs/sdd-project-canonicalization.md`. Renames 4 scalar
    `"workspaceId"` columns (`TimeEntry`, `Receipt`, `WorkOrder`,
    `RuleSuggestion`) to `"projectId"` (retaining `RuleSuggestion.workspaceName`),
    3 array/derived columns (`OverheadProrationPolicy.targetProjectIds`,
    `AllocationSet.derivedProjectId`, `FinancialStatementSet.personalProjectIds`),
    4 FK constraints, and 4 indexes; pairs with updated
    `docs/sql/ledger-line-view.sql` exposing `"projectId"`. Rehearsed locally
    on PostgreSQL 17 (10/10 migrations, `db:guards`, `validate:sql` 26/26,
    zero Prisma diff, 11/11 Postgres integration suites 266/266). Fly machine
    `781e457b557e38` was suspended. Rehearsed both migrations + `"LedgerLine"`
    view swap + `_prisma_migrations` checksum rows on Neon temp branch
    `br-broad-dream-al0fcp8s`, then **applied to production on 2026-12-21**
    (owner-approved) via `complete_database_migration(apply_changes=true)`
    (temp branch auto-deleted); checksum
    `0caafb85e40c39f168759d63f3ff26acc2780fa73c7a7adc19542fe92e831fa7`.
    Post-apply checks: `_prisma_migrations` has 10 finished rows;
    `"LedgerLine"` exposes `projectId` (16,287 rows); 0 remaining
    `%workspaceId%` / `%workspaceIds%` columns in `public`
    (`RuleSuggestion.workspaceName` retained); 25 public triggers intact; all
    13 `*_projectId_fkey` constraints have `convalidated = true`. Merged to
    `main` (`2b74c70`) and deployed via GitHub Actions (`CI` run
    `50850311606` and `Deploy to Fly.io` run `50850311911` both succeeded).

11. `20261223000100_account_archive` — adds `Account.archivedAt` for reversible archival.
12. `20261223000200_restrict_account_deletion` — see the [Bank Account application record](#bank-account-management--production-application-record-2026-12-23-owner-approved).
13. `20261224000100_review_confirmations` — [tracked migration](../prisma/migrations/20261224000100_review_confirmations/migration.sql)
    adding `ReviewConfirmation`, its status enum and the `DISPOSITION_SET` review action.
    This entry records the repository change only.
14. `20261228000100_source_statement_storage` — see the [source statement application record](#source-statement-storage--production-application-record-2026-12-28-owner-approved).
15. `20261230000100_finance_export_snapshot` — additive immutable
    `FinanceExportSnapshot` table (no `updatedAt`, no `isDraft`; unique index
    `(userId, scopeFingerprint, revision)` and index `(userId, createdAt)`).
    Rehearsed on fresh disposable PostgreSQL 17 (`15/15` migrations +
    `test:finance-export-snapshots-postgres` `7/7` passed). **Applied to
    production on 2026-12-30** (owner-approved) via Neon temp-branch rehearsal
    (`br-weathered-dream-alethqb4`, auto-deleted) and
    `complete_database_migration`; `_prisma_migrations` row recorded
    (checksum `0aaee3c8aba5e60e049d0cc916fe0c2c412c746d7ff5275f6a95e0bd474f02ba`,
    15 finished migrations). Grants are append-only `SELECT, INSERT` to
    `backoffice_app` only, matching `docs/sql/app-baseline-grants.sql` (no
    `UPDATE`/`DELETE`, no `backoffice_operator` or `PUBLIC` access).

## Drift check & existing databases

- Stage A rehearsal on local disposable Postgres:
  - baseline apply → `prisma migrate diff --from-config-datasource --to-schema` = no diff;
  - baseline + additive matrix verified (personal, explicit property with conflicting
    CLIENT left NULL, freelance compatible, `both`/unknown left NULL, personal with
    OTHER compatible);
  - fresh DB `prisma migrate deploy` applied both Stage A migrations with zero residual diff.
- Manual `docs/sql` objects (view/functions/triggers) are intentionally outside the
  Prisma baseline; they are installed/verified by `pnpm db:guards`.
- **Existing production database:** the one-time baseline resolution is complete
  (record below). Do not repeat it for Stage B. Rehearse pending migrations and
  guards on a disposable database before requesting approval for a production change.

## Production application record (2026-12-14, owner-approved)

- Read-only introspection of the production Neon `neondb` branch: 92 base tables,
  92-table columns hash identical to the baseline (`4d292f045f15abc333fb8c8dd905c0cc`),
  267 indexes identical; the only pre-existing drift was the intentional `docs/sql`
  objects (`LedgerLine` view, guard functions/triggers incl. two split-sum constraint
  triggers).
- Applied `prisma migrate resolve --applied 20261214000000_baseline`, then
  `prisma migrate deploy` for `20261214000100_user_preference_business_type`, then
  `pnpm db:guards` on production. Verified both `_prisma_migrations` rows finished,
  `UserPreference.businessType` enum column present, `backoffice_period_guard`
  installed on `Invoice`/`InvoicePayment`, and backfill counts recorded
  (NULL=3, personal=5, freelance=3; unresolved legacy owners left NULL).
- No application deploy/push or Fly flag changes were part of this step.

## Bank account management — production application record (2026-12-23, owner-approved)

- Rehearsed `20261223000100_account_archive` (nullable `Account.archivedAt`)
  and `20261223000200_restrict_account_deletion` (five cascading FKs replaced;
  `ImportBatch` already restricted) on a temporary production branch. Then
  applied both to production through `prisma migrate deploy` before merging
  the release. Verified all 12 migrations current, all six inbound Account FKs
  validated with `ON DELETE RESTRICT`, 25 enabled public triggers,
  `LedgerLine` present and 34 raw queries valid. Account, Transaction and
  ImportBatch counts were unchanged; no account was archived by migration.
- The schema-first migrations kept the old release safe while it was serving:
  no accounts were archived yet, and restrictive FKs immediately prevented
  cascades. Fly then replaced its single web machine with v396 from commit
  `12e0131` (PRs #13–#14), so old and new writers did not overlap. The worker
  was not changed or deployed. Image build, standalone health smoke test and
  final main CI all passed. Do not use mixed-version writers in a future
  multi-machine rollout: drain writers or stage guarded writers and withhold
  lifecycle actions until cutover. A later deploy stalled in the remote
  builder's TypeScript check; `deploy.yml` now builds and checks the image on
  the GitHub runner before pushing it to Fly.
- Rollback: stop lifecycle mutations and retain the nullable column and
  restrictive keys. Do not restore an archive-blind writer while archived
  rows exist. Restoring code cannot recover a deleted account; use the
  approved recovery procedure if needed.

## Source statement storage — production application record (2026-12-28, owner-approved)

14. `20261228000100_source_statement_storage` — additive F1 storage for
    `SourceStatementBatch` and `SourceStatementLine`. Rehearsed on Neon
    `br-late-river-alh548he`, then applied via `complete_database_migration`.
    Verified 14 finished migrations and checksum
    `03c20bbd2dfc0dd7558f709aba6b5a5589bc419cad43843f1a2fc5b5907ef031`.
    Separately installed `source-statement-guard.sql` atomically: seven
    functions with pinned search paths, seven enabled triggers, and `PUBLIC`
    revokes for `DELETE`, `TRUNCATE` and purge execution. Capture stayed off.
    The non-owner login cutover was a separate operation. This entry records
    the migration-time state only. See [later cutover and enablement evidence](bank-to-books/STATUS.md#recorded-rollout)
    and [Bank-to-Books stop rules](source-statement-roles.md#bank-to-books-stop-rules)
    before planning any further work.
