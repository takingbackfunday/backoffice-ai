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
  `scripts/apply-sql-guards.mjs` reapplies all three and verifies the view,
  guard functions and key triggers exist.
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
3. `20261215000100_review_assignments` — **local Stage B checkpoint only**.
   Adds four review tables, three enums and nullable reversal metadata for
   `InvoicePayment` and `SecurityDepositEvent`. The unique transaction links
   remain in place. No data backfill, role changes or account migration.
   Rehearsed from the baseline on disposable PostgreSQL on 2026-12-15 with
   guards and SQL validation. Apply before serving code that reads `reversedAt`.
   Do not infer production approval from the Stage A record below.
4. `20261216000100_assignment_batch` — **local Stage C C5a checkpoint only**.
   Additive enum values `ASSIGNMENT_BATCH_APPLY` and `ASSIGNMENT_BATCH_REVERSE` on
   `ReviewActionType`. No table, column or data change. Applied on disposable
   `stagec_test` on 2026-12-16 with guards. **Not applied to production**; the
   feature stays dark behind `REVIEW_BROAD_BATCH_ENABLED` until approved.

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
