# Checkpoint A report — Schema + pure core (Interim Financial Statements)

**Date:** 2026-12-03 · **Branch:** `feat/financial-statements` · **Flag:** `FINANCIAL_STATEMENTS_ENABLED` not wired yet (default off)
**Exit criteria:** `pnpm test` green (101 files / 1,233 tests, 79 new) · `pnpm lint` 0 errors, new files warning-free · no DB connection, no `db:push`, schema additive only and **not pushed**.

## Modules

| File | Scope |
|---|---|
| `prisma/schema.prisma` (additive) | `StatementRole` + `Category.statementRole`, `BalanceSource`, `AccountBalanceAnchor`, `DebtKind`/`DebtStatus`/`Debt`/`DebtBalance`, `BalanceItemKind`/`BalanceItem`, `StatementSetStatus`/`FinancialStatementSet`/`FinancialStatementSnapshot` (SDD §2) |
| `src/lib/financial-statements/types.ts` | `Cents` re-export, buckets, roles, warnings/blockers, engine DTOs, interest-group name map |
| `src/lib/financial-statements/balances.ts` | UTC-day helpers, entered-statement-period anchors, conflicts, `balanceAt`, roll-forward ties |
| `src/lib/financial-statements/classify.ts` | Rules 1–6 precedence, disjoint bridge, classify warnings |
| `src/lib/financial-statements/income-statement.ts` | Group/category lines, interest split, depreciation line, memo (EBITDA/DSCR), period labels |
| `src/lib/financial-statements/balance-sheet.ts` | Net assets, equity tie, difference attribution with subjects, debt schedule (debts + cards), deposits, fixed assets, other items |
| `src/lib/financial-statements/readiness.ts` | Blockers/warnings per step, waivers, nextActions ordered by step then impact |
| `src/lib/financial-statements/role-suggestions.ts` | Seed name → role suggestions; improvement suggestions from `CAPITAL_PURCHASE` rows |
| `src/lib/financial-statements/preview.ts` | Pure composition used by tests now, service/MCP/app later |
| `src/lib/seed-categories.ts` | New-user seeds gain `statementRole`; adds *Owner contribution*, *Loan proceeds*, *Capital improvement / asset purchase* |

## Gate results (SDD §11)

| # | Gate | Where |
|---|---|---|
| 1 | Disjoint bridge = gross activity (300 random fixtures + parity helper `grossActivityCents`) | `classify.test.ts` |
| 2 | Attribution components sum to Δ exactly (400 random fixtures); complete fixture Δ = 0 (60 fixtures) | `balance-sheet.test.ts` |
| 3 | Card purchase counted once; payment legs net to 0 | `classify.test.ts` |
| 4 | Transfer to out-of-scope → `TRANSFER_RESIDUAL` + matching component | `balance-sheet.test.ts` |
| 5 | Mortgage all-interest → `PRINCIPAL_NOT_RECORDED`, debt component = principal; split clears both | `balance-sheet.test.ts` |
| 6 | Deposit = liability, not revenue; booked-as-rent → deposits component | `balance-sheet.test.ts` |
| 7 | Owner draw on a personal project → equity, never expense | `classify.test.ts`, `preview.test.ts` |
| 8 | Capital purchase out of the P&L; cleared by `IMPROVEMENTS` item | `balance-sheet.test.ts` |
| 9 | 18th anchor rolls to exact month-end; missing row → break of that amount; sign hint | `balances.test.ts` |
| 10 | Allocation precedence; unresolved portion falls through (resolves to role/group rules) | `classify.test.ts` |
| 15 | Suggestions never write (pure output only) | `role-suggestions.test.ts` |

Gates 11–14 and 16 are service/CI gates and land in Checkpoints B–D.

## Deviations from the SDD (with reasons)

1. **Fixed-assets attribution term.** The SDD shorts to `ΔFA − CAPITAL_PURCHASE + depreciationInNI`. Implemented as `Δ(cost + improvements gross basis) + Σ CAPITAL_PURCHASE (signed)`. With the SDD's own single-source rule (P&L depreciation = ΔAccumulated depreciation from the same `BalanceItem` rows), the `ΔFA` term and `depreciationInNI` **cancel exactly**; taking `ΔFA` net of depreciation and adding `depreciationInNI` again double-counts the period's depreciation. The implemented components sum to Δ exactly under both `includeDepreciation` settings and the 400-fixture property test enforces it.
2. **`DEBT_BALANCE_MISSING` threshold.** The SDD says "no balance near O or near D" without a number. Implemented: no balance within 120 days → blocker; nearest balance 32–120 days away → `DEBT_BALANCE_FAR` warning. This mirrors the anchor rules (120-day blocker, 31-day warning) and keeps both codes reachable.
3. **`COVERAGE_GAP` literal trigger.** "No rows in a month that has later rows" is applied literally, so months before an account's first row are gaps too (each is one zero-activity confirmation). Interior and silent-tail gaps use the same waivable blocker.
4. **`preview.ts` added.** The SDD's file list stops at `readiness.ts`; a pure composer was added so app/MCP/service share one composition and the pure tests can exercise the whole engine without a DB. It does no I/O.
5. **Draws and contributions cancel out of attribution.** Proven algebraically: `−C + Dr` cancels with the draw/contribution buckets, so no separate attribution component exists (and none is needed).
6. **`BalanceItem` carry-forward keying.** Property kinds key per property (one current value each); `OTHER_ASSET`/`OTHER_LIABILITY` key per property + label. Documented in `balance-sheet.ts`.

## Notes for Checkpoint B

- `load.ts` must pass exactly `(O, D]` rows as `rows` (Jan 1 → as-of) and the wider anchor window as `balanceRows`; the identity depends on it.
- Entered `StatementPeriod`s are read through with no copying via `anchorsFromStatementPeriods` + `isEnteredStatementPeriod`.
- Mixed currency and the 20,000-row cap are loader/service guards; the pure engine already exposes `MULTI_CURRENCY`.
