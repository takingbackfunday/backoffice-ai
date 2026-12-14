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

## Drift check & existing databases

- Rehearsed on local disposable Postgres:
  - baseline apply → `prisma migrate diff --from-config-datasource --to-schema` = no diff;
  - baseline + additive matrix verified (personal, explicit property with conflicting
    CLIENT left NULL, freelance compatible, `both`/unknown left NULL, personal with
    OTHER compatible);
  - fresh DB `prisma migrate deploy` applies both migrations with zero residual diff.
- Manual `docs/sql` objects (view/functions/triggers) are intentionally outside the
  Prisma baseline; they are installed/verified by `pnpm db:guards`.
- **Before first production deploy:** owner must read-only introspect the live Neon
  schema against the baseline (report any drift caused by prior manual DDL/`db push`),
  then authorize `prisma migrate resolve --applied 20261214000000_baseline` on the
  existing production database before `prisma migrate deploy` for the additive
  migration and `pnpm db:guards`. Do not point tests or `db push` at production.
