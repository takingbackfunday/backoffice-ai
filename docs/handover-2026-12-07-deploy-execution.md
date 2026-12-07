# HANDOVER — Deploy execution: apply Phase 2 DDL, then push v330 (owner-gated)

**Date:** 2026-12-07 (session #7 prep) · **Repo:** `~/backoffice-ai` (takingbackfunday/backoffice-ai) · **Status of this document:** an execution runbook for the next agent; **nothing here has been executed against production yet.**

This handover prepares the owner-requested deployment of the current unpushed work (Checkpoint B). It exists because the owner wants to close the drift between local `main` and `origin/main`, and because there is a **hard ordering constraint**: the production database must get the Phase 2 additive DDL **before** `main` is pushed (pushing deploys v330 via GitHub Actions).

## The hard constraint (do not violate)

The unpushed code at HEAD reads Phase 2 schema **unconditionally**, even with `LEDGER_SPLITS_ENABLED` off:

- `/transactions` page and `GET /api/transactions` include `splits` (needs `"TransactionSplit"`).
- Statements loader, dashboard widgets, accountant export, tax close select `splitRevision`/`splits`.
- The pivot raw SQL reads the `"LedgerLine"` view.
- The period-lock guard trigger array includes `"TransactionSplit"` after the guard script is reapplied.

Deploying v330 onto the current production schema (verified today: 78 tables, **no** `TransactionSplit`, **no** `LedgerLine`) would break those surfaces with `P2021`/raw-SQL errors. **Order: DDL first (H2), then push/deploy (H4).** The DDL is additive and harmless while v329 keeps serving.

## Prepared artifacts (already rehearsed, committed)

- `docs/sql/phase-two-prod-expand.sql` — the exact additive delta, generated with `prisma migrate diff` from `e59f467` (the live v329 schema) to the HEAD datamodel. Only `33f4d32` touched `prisma/schema.prisma` in that range. Non-idempotent by design (unexpected state stops the rollout), same style as `phase-one-prod-expand.sql`.
- Rehearsal evidence (fresh disposable PostgreSQL 17, deleted afterwards):
  1. Pushed the `e59f467` datamodel (v329-equivalent schema).
  2. Applied `phase-two-prod-expand.sql` — all statements succeeded.
  3. `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` → `-- This is an empty migration.` (end state exactly equals the HEAD datamodel).
  4. Applied `period-lock-guard.sql`, `ledger-line-view.sql`, `split-sum-guard.sql` — all clean.
  5. `pnpm test:splits-postgres` against that database → **9/9 passed**; `to_regclass` checks confirmed the table, the view and both triggers (`backoffice_period_guard` on `TransactionSplit`, `backoffice_transaction_split_sum`).
- Production read-only pre-check (Neon MCP): project `steep-frost-95906057` (org `org-jolly-poetry-48918455`), branch `production` = `br-lingering-tooth-aln5sbf3` (default/primary, state `ready`); `get_database_tables` shows no `TransactionSplit`/`LedgerLine`.

## Standing rules that bite

- **Never `prisma db push` to production.** Prod DDL goes through the Neon MCP (`prepare_database_migration` → rehearse on its temporary branch → `complete_database_migration(apply_changes=true)`), additive only, **owner confirmation per step**.
- After any prod schema step, reapply only the **idempotent** `docs/sql` scripts (`period-lock-guard.sql`, `ledger-line-view.sql`, `split-sum-guard.sql`). Never rerun the non-idempotent expand scripts.
- **Never push/deploy/set flags without explicit owner approval.** Pushing `main` deploys via Actions. Verify deploys with `gh run list`, not `fly logs`.
- Do not reproduce secrets in output. Do not fetch XLSX/files.
- `LEDGER_SPLITS_ENABLED` stays unset until a **separate** H4 decision; the default MCP catalog must stay 23 tools until then.
- Neon note: `prepare_database_migration` splits its SQL on every semicolon, including inside `$$` function bodies. `phase-two-prod-expand.sql` and `ledger-line-view.sql` are safe (semicolons only end statements). If `period-lock-guard.sql` / `split-sum-guard.sql` fail to prepare for that reason, apply those two idempotent files with `run_sql` on the production branch instead (each is a single transaction; safe to reapply).

## Execution runbook

### 0. Verify the starting state (read-only)

```sh
cd ~/backoffice-ai && git status --short --branch && git log --oneline -3
curl -sS https://backoffice.cv/api/health          # expect ok (v329)
source ~/.nvm/nvm.sh && nvm use 20                 # Node 20.20.2
```

Expected: tree clean, local `main` ahead of `origin/main` (the unpushed Checkpoint A/B commits), health ok. Confirm with the owner that this is still the intended release.

### 1. H2 rehearsal on a Neon temporary branch (no prod write)

Read `docs/sql/phase-two-prod-expand.sql` and call, with the project id:

```
prepare_database_migration({
  project_id: "steep-frost-95906057",
  migration_sql: <contents of docs/sql/phase-two-prod-expand.sql>
})
```

- Inspect `data.migration_result`: every statement must succeed on the temporary branch.
- Then discard the rehearsal branch:

```
complete_database_migration({
  migration_id: <from prepare>,
  migration_sql: <exact same SQL>,
  database_name: "neondb",
  project_id: "steep-frost-95906057",
  temporary_branch_id: <from prepare>,
  parent_branch_id: "br-lingering-tooth-aln5sbf3",
  apply_changes: false
})
```

Report both results to the owner. **This satisfies the roadmap exit criterion "DDL rehearsed on a temp Neon branch".**

### 2. H2 apply to production (owner confirms this step)

Repeat `prepare_database_migration` with the same SQL, inspect `migration_result`, then:

```
complete_database_migration({ ..., apply_changes: true })
```

Then apply the three idempotent scripts, each via `prepare_database_migration` + `complete_database_migration(apply_changes: true)` (or `run_sql` if the `$$` split issue bites), **in this order**: `period-lock-guard.sql` → `ledger-line-view.sql` → `split-sum-guard.sql`.

### 3. Post-DDL verification (read-only; paste results to the owner)

```
get_database_tables({ project_id, branch_id: "br-lingering-tooth-aln5sbf3" })
  → "TransactionSplit" and "LedgerLine" present
```

```
run_sql({ project_id, branch_id: "br-lingering-tooth-aln5sbf3", sql: `
  SELECT to_regclass('"TransactionSplit"') IS NOT NULL AS table_ok,
         to_regclass('"LedgerLine"') IS NOT NULL AS view_ok,
         (SELECT count(*) FROM pg_trigger WHERE tgname = 'backoffice_period_guard'
            AND tgrelid = '"TransactionSplit"'::regclass) AS period_guard,
         (SELECT count(*) FROM pg_trigger WHERE tgname = 'backoffice_transaction_split_sum') AS sum_guard,
         (SELECT count(*) FROM "TransactionSplit") AS split_rows,
         (SELECT count(*) FROM "Transaction" WHERE "splitRevision" <> 0) AS revised_rows
` })
  → table_ok=t, view_ok=t, period_guard=1, sum_guard=1, split_rows=0, revised_rows=0
```

Any statement error, or anything other than the values above → stop, report to the owner, do not push.

### 4. H4 push + deploy (owner approves the push explicitly)

```sh
git push origin main
gh run list --repo takingbackfunday/backoffice-ai --limit 3    # CI then deploy
```

Watch CI (lint, full suite, timezone suite, `validate:sql` with the view, all four disposable-PG steps including the new splits suite) and the deploy workflow; then:

```sh
curl -sS https://backoffice.cv/api/health      # expect ok after deploy (v330)
flyctl releases -a backoffice-ai | head -3     # optional: confirm the new release
```

If CI fails: **do not re-run the DDL** (it is already applied and harmless); fix the failure, commit, push again. If the deploy fails, v329 keeps serving against the additive schema; retry or fix forward.

### 5. Post-deploy smoke (owner session where needed)

- Health ok; `/transactions`, `/dashboard`, `/pivot` load (the view now exists).
- MCP: reconnect the client (a first reconnect can time out — retry) and confirm the catalog is still **23 tools** (flag off).
- Optional spot-check with the owner: totals in statements/export unchanged vs before the deploy (gate 5: flags off → totals unchanged; no split rows exist yet).

### 6. Flag enablement — separate decision, not part of this runbook

When the owner decides to use splits (H4 per track, H5 review follows):

```
flyctl secrets set LEDGER_SPLITS_ENABLED=1 -a backoffice-ai
```

Machine restarts; reconnect MCP → catalog gains exactly `get_transaction_splits` + `set_transaction_splits` (25 tools). Confirm totals unchanged and review on real data. Do not enable it in the same step as the deploy without an explicit owner request.

## References

- `docs/checkpoint-b-phase-two-report.md` — checkpoint scope, pinned semantics, evidence.
- `docs/roadmap-accounting-depth-phase-two.md` — H2/H4/H5 and Checkpoint F (this runbook is the F-scope DDL/deploy portion pulled forward at the owner's request).
- `docs/handover-2026-12-06.md` — standing gotchas (Node 20, no prod push, MCP reconnect, CI runs via `gh`).
- `docs/sql/phase-one-prod-expand.sql` — the pattern this expand script follows.
