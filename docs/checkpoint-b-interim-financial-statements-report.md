# Checkpoint B report — Loader, service, API routes (Interim Financial Statements)

**Date:** 2026-12-03 · **Branch:** `feat/financial-statements` · **Flag:** `FINANCIAL_STATEMENTS_ENABLED` (default off)
**Exit criteria:** unit suite green (102 files / 1,238 tests) · `pnpm lint` 0 errors, new files warning-free · `DIRECT_URL="postgresql://x:x@localhost/x" pnpm build` green (all statements routes compiled) · **postgres suite written + CI job added, not run locally (no local PostgreSQL on this machine — see below)**.

## Modules

| File | Scope |
|---|---|
| `src/lib/financial-statements/errors.ts` | `FinancialStatementsError` (status + code), shared by loader and service |
| `src/lib/financial-statements/load.ts` | Owner-scoped loader: accounts, groups/categories (via `resolveLedgerCategory`), stored anchors ∪ entered statement periods, debts, items, properties, leases, period rows + wider balance window, active allocations (validated to sum), movement matches (validated like the tax-close report), 20k row cap, currency guard |
| `src/lib/financial-statements/service.ts` | `createFinancialStatementsService(db)` + singleton: set CRUD, preview (with role/improvement suggestions), freeze, issue-preview, issue, snapshots, waivers, anchors/debts/balances/items CRUD, evidence validation |
| `src/lib/financial-statements/config.ts` | Flag + optional `FINANCIAL_STATEMENTS_ENABLED_USER_IDS` owner allow-list |
| `src/lib/tax-close/snapshot.ts` | Extracted `hashCanonical()`; `computeSnapshotHash` delegates to it |
| `src/app/api/finance/statements/**` (10 files) | `_lib.ts` wrapper (session auth, flag → 404, attended mode for issue), sets list/create, get/patch/delete, preview, freeze, issue-preview, issue (attended), snapshots, waivers |
| `src/app/api/finance/balance-anchors/**`, `balance-items/**`, `debts/**` (7 files) | CRUD routes, all `authedRoute`-equivalent through `statementsRoute` + zod |
| `src/app/api/categories/[id]/route.ts` | PATCH schema gains `statementRole` (nullable); persists through the existing `data` spread |
| `vitest.financial-statements-postgres.config.ts` | Loopback `_test` URL guard, mirrors the property-postgres pattern |
| `src/lib/financial-statements/service.postgres.ts` | Disposable-DB suite: scope validation, preview/tie, read-through anchors, roll-forward break, freeze revisions + stable hashes, issue/idempotency/refusals, waivers, isolation, anchor/debt/item CRUD, force delete |
| `src/app/api/finance/statements/[setId]/issue/route.test.ts` | Attended route contract: bearer/session/origin refusals, hash + attestation validation, 409 mapping, flag 404 |
| `.github/workflows/ci.yml` | New disposable-Postgres job `pnpm test:financial-statements-postgres` |

## Gate groundwork (SDD §11)

| # | Status |
|---|---|
| 11 | Freeze hash stable across re-freezes, changes with the ledger (postgres suite); byte-identity of PDF/XLSX lands in D |
| 12 | Wrong `previewHash` → 409 with no write; open blockers refuse issue; waivers clear; idempotent re-issue; bearer + cross-origin refused (route test) |
| 13 | Foreign set/anchor/debt/item IDs → 404 with empty lists for the other tenant (postgres suite); catalog-with-flag-off lands in D |
| 14 | Mixed-currency set → 400 `MULTI_CURRENCY` (service + suite) |
| 15 | Suggestions are pure output; the apply action round-trip lands in C |
| 16 | No raw SQL added; `pnpm validate:sql` unchanged (CI runs it) |

## Deviations and decisions

1. **Postgres suite not run locally.** This machine has no PostgreSQL server or container runtime (`postgres`, `initdb`, Docker all absent; port 5432 closed). The suite + validated config + CI job are in place and typechecked; CI (or the owner's disposable DB) runs it. This is the one unchecked B exit criterion.
2. **Snapshot payload includes `classified`, `bucketTotals` and `grossActivityCents`.** The SDD's payload list stops at "inputs digest", but the XLSX tabs (Transactions with bucket + rule number, Bridge) and the "preview = download" gate require the detail at freeze time; recomputing later would break byte-identity. Documented for D.
3. **Waiver route added** (`PUT /api/finance/statements/[setId]/waivers`). It is not in the SDD route table, but §8 issue requires waived blockers with written explanations, so the app needs a write path.
4. **Mutations and the fresh preview.** Set-scoped mutations return the updated set; anchor/debt/item routes return the record. The C hook (`use-statement-set`) refetches `/preview` after every mutation, which satisfies the "no router.refresh races" intent without every CRUD route loading a full statement preview.
5. **Edits return a set to DRAFT.** Both `updateSet` and `setWaivers` reset `status` to `DRAFT`; issued snapshots stay immutable and downloadable.
6. **`Debt` kind `OTHER` takes no balances** (card metadata), enforced in the service, per SDD §2 "Linked cards".
7. **Evidence fields** are free text ≤ 500 chars and reject 9+ digit runs (the SDD §13 rule) in the service.
