# Checkpoint C report — App surface (Interim Financial Statements)

**Date:** 2026-12-03 · **Branch:** `feat/financial-statements` · **Flag:** `FINANCIAL_STATEMENTS_ENABLED` (default off)
**Exit criteria:** `pnpm run build:capabilities --check` green · `pnpm lint` 0 errors, no new warnings · `DIRECT_URL="postgresql://x:x@localhost/x" pnpm build` green (both pages compiled) · unit suite 102 files / 1,238 tests green · manual click-through not run in a browser here (see below).

## What landed

| File | Scope |
|---|---|
| `src/app/financial-statements/page.tsx` + sidecar | List sets; defaults to current year, last month-end, all accounts pre-ticked; create → detail |
| `src/app/financial-statements/[setId]/page.tsx` + sidecar | Server-loads `previewStatements` + account/workspace options; 404 on foreign/off |
| `src/components/financial-statements/statements-client.tsx` | List + new-set form |
| `.../statements-rail.tsx` | Five-step rail with live blocker/warning counts and readiness badge |
| `.../scope-step.tsx` | Entity, year, as-of, accounts, personal projects, comparatives, depreciation |
| `.../books-step.tsx` + `anchor-form.tsx` | Coverage gaps, stored anchors + add/delete, balances with provenance, roll-forward table |
| `.../classify-step.tsx` | Classify blockers, row warnings, role suggestions with per-row “Apply” (PATCH `/api/categories/[id]`) |
| `.../assets-debts-step.tsx` + `debt-form.tsx` + `balance-item-form.tsx` | Fixed assets (with “suggested improvements”), debt schedule + dated balances, deposits, other items |
| `.../review-step.tsx` + `income-statement-table.tsx` + `balance-sheet-table.tsx` + `issue-panel.tsx` | Statements, difference attribution, freeze, snapshots with PDF/XLSX links, owner attestation → issue |
| `.../blocker-list.tsx` | Waive / un-waive with written explanation; deep links |
| `.../hooks/use-statement-set.ts` | One client state; every mutation refetches `/preview` (no `router.refresh()` races) |
| `src/components/layout/sidebar.tsx` + `/api/finance/statements/enabled` | `📑 Financial statements` appears for every business type only when the server flag is on for the user |
| `/transactions` + upload | Deep links now work: `?accountId&categoryId&projectId&dateFrom&dateTo` seeds the ledger filters; `/upload?accountId=` preselects the import account |
| `docs/mcp-product-parity.md` | Parity inventory row for the two new pages (keeps the inventory test green) |

## Deviations and decisions

1. **Sidebar flag via a server endpoint, not a layout prop.** No layout renders `<Sidebar />`; 21 pages call it directly. The entry is gated by `GET /api/finance/statements/enabled` (auth + allow-list aware) instead of editing 21 call sites. Behaviour matches the SDD: hidden when the flag is off, visible for every business type when on.
2. **Deep-link prefiltering required two small additions to existing screens** (`/transactions` initial filters; `/upload` account preselection). Both are additive and were kept minimal.
3. **`PreviewResult` grows anchors, debts, items, coverage and roll-forward** so one preview refetch refreshes every form and table. The snapshot payload also carries coverage and roll-forward (D’s Roll-forward XLSX tab needs them at freeze time).
4. **Comparative columns (R8) render as scope options only.** The IS table shows the current period; PRIOR_YTD/PRIOR_FY columns are computed by the same pure engine and land with R8 (explicitly allowed to slip in PRD §8).
5. **`anchor-form`/`debt-form`/`balance-item-form` are overlay dialogs** (role=dialog, Escape/Cancel) rather than the shadcn Dialog — the repo Dialog is available but the overlay keeps each file small and dependency-light.
6. **Manual browser click-through was not run here** (no browser tooling); the pages compile, the API calls are typed and the flows are exercised by the service/route tests. The PRD §8 data track (H3) still gates real figures.

## Next

Checkpoint D — exports (`render-xlsx.ts` 9 tabs, `render-pdf.tsx` 4 sections, byte-identity test) and the MCP surface behind `FINANCIAL_STATEMENTS_ENABLED`, then E.
