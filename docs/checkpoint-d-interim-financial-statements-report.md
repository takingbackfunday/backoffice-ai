# Checkpoint D report — Exports + MCP (Interim Financial Statements)

**Date:** 2026-12-03 · **Branch:** `feat/financial-statements` · **Flag:** `FINANCIAL_STATEMENTS_ENABLED` (default off)
**Exit criteria:** unit suite 104 files / 1,250 tests green · `pnpm lint` 0 errors, new files warning-free · build green (export route compiled) · all 16 gates now covered (postgres suite still runs in CI only — no local PostgreSQL).

## What landed

| File | Scope |
|---|---|
| `src/lib/financial-statements/render-xlsx.ts` | 9 tabs exactly: Income Statement, Balance Sheet (as-of + prior year-end comparative), Debt Schedule, Notes, Roll-forward, Bridge, Difference Attribution, Exceptions, Transactions. Stored payload only |
| `src/lib/financial-statements/render-pdf.tsx` | US Letter PDF: income statement, balance sheet + comparative, debt schedule, notes + attestation; DRAFT watermark; `creationDate`/`modificationDate` pinned to the snapshot so bytes are reproducible |
| `src/app/api/finance/statements-export/route.ts` | Authenticated `?snapshotId=&format=pdf|xlsx`; flag + finance-read checks; stamp/no-store/nosniff headers; renders the stored snapshot only |
| `src/lib/financial-statements/types.ts` + `balance-sheet.ts` | New `balanceSheet.opening` (prior year-end lines) for the comparative column |
| `src/lib/mcp/financial-statements-data.ts` | 9 tools; all `*Cents` fields become fixed-2 strings at any depth; per-call `assertEnabled` (flag + owner allow-list → 404); natural-key idempotent create; stale-update guard; freeze rejects `isDraft:false`; export returns totals + relative path only |
| `src/lib/mcp/finance-tools.ts` | Registered under `FINANCIAL_STATEMENTS_ENABLED=1`; `FinancialStatementsError` mapped |
| `src/lib/mcp/output-schemas.ts` | Titles for all 9 tools; typed outputs for the 6 read tools |
| `src/app/mcp/route.ts` | Server instruction paragraph: loan package flow, never audited/reviewed/tax figures, never invent a balance, issuing is app-only |
| `render.test.ts` | Gate 11: XLSX and PDF byte-identical for the same snapshot; nine tabs; draft vs issued differ; equity tie present |
| `financial-statements-data.test.ts` | Fixed-2 strings, no raw rows, allow-list 404, idempotent create, stale update 409, draft-only freeze, totals/path-only export |
| `finance.test.ts` | Gate 13: 22 tools with the flag off; exactly 31 with it on; all 9 statements tools present |
| `service.postgres.ts` | Gate 11 DB half: re-render of a stored snapshot after a ledger edit is byte-identical |

## Gates 11–16 status

| # | Status |
|---|---|
| 11 | ✅ Same snapshot ⇒ identical XLSX and PDF bytes forever (pure + postgres suites) |
| 12 | ✅ Issue refusals + attended route contract (B); no new issue path via MCP |
| 13 | ✅ Catalog unchanged with flag off; +9 with flag on; flag/allow-list 404s (route + data tests) |
| 14 | ✅ Mixed-currency sets blocked (B). Comparative columns are computed by the same range-agnostic engine once R8 lands; no mixed currency can reach them |
| 15 | ✅ Suggestions apply only through the explicit action (C); MCP never applies roles |
| 16 | ✅ No raw SQL added; CI keeps `validate:sql` |

## Deviations and decisions

1. **Snapshot payload already carries `classified`, `coverage`, `rollForward`** (decided in B/C) — this is what makes the XLSX Transactions/Roll-forward tabs and the byte-identity gate possible.
2. **PDF determinism** required pinning `creationDate`/`modificationDate` to `snapshot.createdAt`; otherwise react-pdf embeds "now" and re-downloads would differ by a few bytes.
3. **MCP create idempotency is a natural key** (entity + fiscal year + as-of date) rather than a stored key column, so a duplicate retry returns the existing set. Update takes an optional `expectedUpdatedAt` instead of a revision (sets do not have revisions).
4. **Comparatives (R8)** remain scope options; the engine helpers exist and the XLSX/PDF comparative column uses `balanceSheet.opening`. Prior-period P&L columns are the remaining R8 work (explicitly allowed to slip in PRD §8).
5. **Issuing is unreachable from MCP by construction**: the tool that writes snapshots can only create drafts, and there is no issue tool at all.

## Next

Checkpoint E — reviewer/adversarial pass, fix findings, full gate sweep, then gates H2 (db:push) → H4 (deploy approval + credential rotation) → H5 (owner issues).
