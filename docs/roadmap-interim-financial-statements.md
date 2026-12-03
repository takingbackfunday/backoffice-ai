# Roadmap: Interim Financial Statements (YTD Income Statement + Balance Sheet)

**Status:** Execution plan · **Companions:** [PRD](./prd-interim-financial-statements.md) · [SDD](./sdd-interim-financial-statements.md) · **Repo:** `~/backoffice-ai` · **Branch:** `feat/financial-statements` · **Flag:** `FINANCIAL_STATEMENTS_ENABLED=1` (default off)

This roadmap slices the SDD into **five engineering checkpoints (A–E)** and **five human gates (H1–H5)**. A checkpoint exits only when its release gates are green locally and its diff is reviewable on its own. Per SDD §11, the flag is enabled for the owner only after all 16 gates pass; per PRD §8, the preview-plus-workbook fallback stays intact until Checkpoint D ships.

## 1. Standing rules

| # | Rule | Source |
|---|---|---|
| 1 | Commit without pushing during development. Never `git push` or deploy without explicit approval — pushing `main` deploys via GitHub Actions. | CLAUDE.md |
| 2 | `pnpm db:push` only after explicit confirmation; production DDL is additive only and confirmed first. | SDD §2, §13 |
| 3 | Flag defaults off; enable for the owner first; UI and MCP catalog unchanged when off. | SDD §10, §11 |
| 4 | Owner-scoped everywhere: `userId` from Clerk, never caller-supplied; foreign IDs → 404. | SDD §13 |
| 5 | The agent never issues, never invents a balance, never calls a draft reviewed/audited/approved. | PRD §6 |
| 6 | Pure core works in integer cents (`Cents` re-exported from `tax-close/types`); `Transaction.date` is a UTC calendar day. | SDD §1, §3.1 |
| 7 | Prefer Prisma; any raw SQL must pass `pnpm validate:sql` first. | CLAUDE.md |
| 8 | New routes: `authedRoute` + zod. The issue route is attended (`taxCloseRoute`-style, `{ attended: true }`): session cookie + same-origin, no bearer. | SDD §8, §9 |
| 9 | Component files ≤ 400 lines; dropdowns inside scroll containers use `PortalDropdown`; `router.refresh()` after navigation-following mutations. | CLAUDE.md |
| 10 | Never reproduce credentials from local instruction files in code, docs, tests, commits or output. Rotate the Neon credential in the tax-close handoff before this ships. | CLAUDE.md, SDD §13 |

## 2. Checkpoint map

```
 H1 · OWNER ANSWERS (PRD §9)                  H3 · DATA TRACK (parallel, owner + agent)
 entity · scope · lender format               import Jan–Nov 2026 · Dec-25 + Nov-26
 debts · assets · statements                  statements · mortgage stmts · 4562 · fixes
       │                                             │
       ▼                                             ▼
 ┌───────────┐   ┌───────────┐   ┌───────────┐   ┌───────────┐   ┌───────────┐
 │     A     │   │     B     │   │     C     │   │     D     │   │     E     │
 │  schema   │──►│  loader   │──►│   app     │──►│  exports  │──►│ hardening │
 │  + core   │   │ + service │   │  surface  │   │   + MCP   │   │ + enable  │
 │ gates 1–10│   │  + routes │   │ 5-step    │   │  PDF /    │   │ all gates │
 │  (no DB)  │   │ gates 11– │   │  rail +   │   │  XLSX     │   │ + review  │
 │           │   │ 16 build  │   │  forms    │   │           │   │           │
 └───────────┘   └───────────┘   └───────────┘   └───────────┘   └─────┬─────┘
                                                                       │
 H2 · db:push (explicit confirmation) ────────────────────────────────┤
 H4 · deploy approval + credential rotation ─────────────────────────►│
                                                                       ▼
                                             H5 · review → waive → attest → ISSUE
                                                  (app-only; never MCP)
```

| Checkpoint | SDD phases | Primary gates | Ends with |
|---|---|---|---|
| **A** — Schema + pure core | §2–§7 | 1–10 | Pure engine green; no DB touched; schema not pushed |
| **B** — Loader + service + API | §8, §9 (routes), §11 | 11–16 groundwork | Service green on a disposable DB; routes type-check |
| **C** — App surface | §9 (UI) | 13 (catalog), 15 (apply) | Click-through of all 5 steps; capabilities check green |
| **D** — Exports + MCP | §8 (exports), §10 | 11, 13–16 | Full 16-gate sweep; MCP preview correct |
| **E** — Hardening + enablement | §11–§13 | all 16 | PR green, db:push, deploy, owner-only flag |

## 3. Checkpoints

### Checkpoint A — Schema + pure core

**Goal.** The whole engine, provable without a database.

**Scope.**

- `prisma/schema.prisma` (additive, **not pushed**): `StatementRole` + `Category.statementRole`, `BalanceSource`, `AccountBalanceAnchor`, `DebtKind`, `DebtStatus`, `Debt`, `DebtBalance`, `BalanceItemKind`, `BalanceItem`, `StatementSetStatus`, `FinancialStatementSet`, `FinancialStatementSnapshot` (SDD §2).
- `src/lib/financial-statements/`: `types.ts`, `classify.ts`, `balances.ts`, `income-statement.ts`, `balance-sheet.ts`, `readiness.ts`, `role-suggestions.ts` (SDD §3–§7).
- Colocated `*.test.ts` per module; property tests for the disjoint bridge (gate 1) and the identity (gate 2); fixture-based tests for gates 3–10.

**Exit criteria.**

- `pnpm test` green; `pnpm lint` clean.
- No DB connection, no `db:push`, nothing committed to `main`.
- Checkpoint report: module list, gate results, any deviation from SDD formulas (with reasons).

### Checkpoint B — Loader, service, API routes

**Goal.** One shared service — app, MCP and exports all call it, so they can never disagree.

**Scope.**

- `load.ts` (owner-scoped Prisma loader, 20,000-row cap, `MULTI_CURRENCY` guard), `service.ts` (`FinancialStatementsError`, preview / freeze / issue / CRUD).
- Routes (SDD §9):

```
GET|POST           /api/finance/statements
GET|PATCH|DELETE   /api/finance/statements/[setId]
GET                /api/finance/statements/[setId]/preview
POST               /api/finance/statements/[setId]/freeze
GET                /api/finance/statements/[setId]/issue-preview
POST               /api/finance/statements/[setId]/issue          (attended)
GET                /api/finance/statements/[setId]/snapshots
GET                /api/finance/statements-export?snapshotId=&format=pdf|xlsx
GET|POST           /api/finance/balance-anchors   PATCH|DELETE /api/finance/balance-anchors/[id]
GET|POST           /api/finance/debts             PATCH|DELETE /api/finance/debts/[debtId]
POST               /api/finance/debts/[debtId]/balances  DELETE …/balances/[balanceId]
GET|POST           /api/finance/balance-items     PATCH|DELETE /api/finance/balance-items/[id]
```

- `Category.statementRole` write path — **three hops**: client body, zod schema, `data` object (CLAUDE.md gotcha). MCP `update_category` gains `changes.statementRole`.
- Extract generic `hashCanonical()` from `tax-close/snapshot.ts` (do not duplicate `canonicalJson`).
- `vitest.financial-statements-postgres.config.ts` mirroring the property-postgres pattern (disposable loopback DB, explicit port, `_test` suffix, no URL options) + a CI step mirroring the existing disposable-Postgres jobs.

**Gates.** 11–16 groundwork: 11 (hash/freeze), 12 (issue 409 + refusals), 13 (isolation via routes), 14 (currency block), 15 (suggestions never auto-write), 16 (SQL, if any).

**Exit criteria.**

- Unit + postgres suites green locally against a disposable DB — never the shared dev branch.
- Mutations return the fresh preview (no `router.refresh()` races); issue rejects bearer and MCP paths.
- CI-equivalent commands pass locally.

### Checkpoint C — App surface

**Goal.** The five-step rail, owner-completable without hand-holding.

**Scope.**

- `/financial-statements` list page + `/financial-statements/[setId]` rail page, both with `page.capabilities.ts` sidecars.
- `src/components/financial-statements/`: `statements-rail.tsx`, `scope-step.tsx`, `books-step.tsx` (+ `anchor-form.tsx`), `classify-step.tsx`, `assets-debts-step.tsx` (+ `debt-form.tsx`, `balance-item-form.tsx`), `review-step.tsx` (+ `income-statement-table.tsx`, `balance-sheet-table.tsx`), `hooks/use-statement-set.ts`.
- Blocker deep-links: `/upload?accountId=`, `/transactions?…`, `/categories`, `/portfolio`, `/projects/[slug]`, `/tax-close/[closeId]`.
- Sidebar entry `📑 Financial statements` behind the flag prop (all business types).

**Gates.** 13 (catalog), 15 (apply action round-trip), plus UI drift checks.

**Exit criteria.**

- `pnpm run build:capabilities --check` passes; `pnpm lint` and `DIRECT_URL="postgresql://x:x@localhost/x" pnpm build` green.
- Manual click-through with the flag on: all five steps render, blockers deep-link, anchor/debt/item forms write.

### Checkpoint D — Exports + MCP

**Goal.** Preview = PDF = XLSX to the cent, plus the agent surface.

**Scope.**

- `render-xlsx.ts` — 9 tabs (Income Statement, Balance Sheet, Debt Schedule, Notes, Roll-forward, Bridge, Difference Attribution, Exceptions, Transactions); `render-pdf.tsx` — 4 sections (IS, BS + comparative, debt schedule, notes + attestation). Both render **stored snapshots only**.
- `src/lib/mcp/financial-statements-data.ts`, registered in `finance-tools.ts` under `if (financialStatementsEnabled())`; output schemas in `output-schemas.ts`; titles in `toolTitles`; server instruction paragraph; catalog omits write tools without `finance:write`.
- MCP tools: `list_financial_statement_sets`, `preview_financial_statements`, `list_balance_anchors` / `list_debts` / `list_balance_items`, `create_/update_financial_statement_set` (idempotency key; owner-stated entity and personal projects), `freeze_financial_statements` (draft only; `isDraft:false` rejected), `export_financial_statements` (totals + path; the agent never fetches or forwards the file).
- Byte-identity test for re-download (gate 11).

**Exit criteria.** All 16 gates green; MCP preview correct with flag on; catalog unchanged with flag off.

### Checkpoint E — Hardening + enablement

**Goal.** Ship it — to the owner only.

**Scope.** Reviewer + adversarial pass; fix findings; full gate sweep; `pnpm validate:sql` if raw SQL was added; then gates H2 → H4 → H5.

**Exit criteria / sequence.**

1. CI green on the PR; checkpoint summaries attached.
2. **H2:** `db:push` confirmed and run (additive).
3. **H4:** deploy approval; `main` push → Fly deploy; verify via `gh run list` per CLAUDE.md.
4. Enable the flag for the owner; run the 5-step flow against real data (H3).
5. **H5:** owner reviews, waives with explanations, signs, issues; PDF handed to the lender.

## 4. Gate → checkpoint matrix (SDD §11)

| # | Gate | Type | Checkpoint |
|---|---|---|---|
| 1 | Disjoint bridge: buckets = gross activity; parity with `summarize_transactions` | Property (pure) | A |
| 2 | Identity: attribution components sum to Δ; complete fixture Δ = 0 | Property (pure) | A |
| 3 | Card purchase + payment: expense counted once; net transfers = 0 | Pure | A |
| 4 | Transfer to out-of-scope account → `TRANSFER_RESIDUAL` + component | Pure | A |
| 5 | Mortgage all-interest → `PRINCIPAL_NOT_RECORDED`; split clears it | Pure | A |
| 6 | Deposit = liability, not revenue; booked-as-rent → deposits component | Pure | A |
| 7 | Owner draw on personal project → equity, never expense | Pure | A |
| 8 | Capital purchase not in P&L; cleared by `IMPROVEMENTS` item | Pure | A |
| 9 | Card cycle: 18th anchor → exact month-end; missing row → break of that amount | Pure | A |
| 10 | Allocation precedence overrides category; unresolved falls through | Pure | A |
| 11 | Re-download PDF/XLSX after edits is byte-identical; hash stable across key order | Service | B (hash) → D (exports) |
| 12 | Issue: stale `previewHash` → 409, no write; bearer + MCP refused; unwaived refused | Service | B |
| 13 | Isolation: foreign IDs → 404, no leakage; catalog unchanged with flag off | Service | B (routes) → D (catalog) |
| 14 | Mixed currency blocked; comparatives never mix currencies | Pure + service | A (engine) → B (block) |
| 15 | Suggestions never write without the apply action | Pure + service | A → C (apply) |
| 16 | `pnpm validate:sql` passes if raw SQL is added; prefer Prisma | CI | any |

## 5. Human gates

| Gate | What | When | Owner action |
|---|---|---|---|
| **H1** | PRD §9 answers: borrower entity; which accounts are business / `Personal` as equity; lender template + as-of date + prior-year BS; debts inventory + statements; property basis + 2025 depreciation; Dec-2025 + Nov-2026 statements | Before C for UI defaults/copy; informs H3 | Answer the six questions |
| **H2** | `db:push` of additive DDL | Before E | Explicit confirmation; use non-pooled `DIRECT_URL` |
| **H3** | Data track (below) | Runs parallel with A–D | Owner supplies imports/statements; agent helps via MCP |
| **H4** | Deploy: push to `main` → Fly; rotate the Neon credential first | After E, all gates green | Explicit approval |
| **H5** | Review → waivers → attestation → **Issue** | After data + flag-on | App-only: name, title, date, "true and complete" |

## 6. Data track (owner + agent; the critical path to a lender-ready package)

| Item | Detail | Source |
|---|---|---|
| Import Jan–Nov 2026 | Every in-scope account, CSV/PDF via `/upload` — a YTD 2026 statement is impossible until this lands | PRD §8 |
| Statement balances | Dec-2025 (opening side) and Nov-2026 (as-of side) for every in-scope account | PRD §8, R2 |
| Debt list + statements | Mortgages, HELOCs, vehicle loans, LOCs, owner loans — with balances | PRD §9 Q4 |
| Fixed assets | Property purchase prices/dates, improvements, accumulated depreciation from the 2025 return (Form 4562) | PRD §9 Q5 |
| Deposits | Lease deposit list; purchase details | PRD §8 |
| Category fixes | Known misclassifications, e.g. "Interest Earned" → Rents received | PRD §1 baseline |

## 7. Verification cheat sheet

```bash
# Engine + unit (gates 1–10)
pnpm test
pnpm lint
DIRECT_URL="postgresql://x:x@localhost/x" pnpm build   # prisma generate needs a URL

# Postgres-backed service suite (disposable loopback DB; explicit port; name ends _test)
pnpm prisma db push                                     # DIRECT_URL → disposable DB
FINANCIAL_STATEMENTS_TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/fs_test \
  pnpm vitest run --config vitest.financial-statements-postgres.config.ts

# Page sidecars
pnpm run build:capabilities --check

# Only if raw SQL was added (real DIRECT_URL required)
pnpm validate:sql
```

CI parity: `lint → test → test:tz → validate:sql → ledger-postgres → obligations-postgres → build`; the new suite slots in as another disposable-Postgres job.

## 8. Risk register

| Risk | Mitigation |
|---|---|
| One-shot quality drop | Checkpoint cadence; stop for review at A–D; reviewer pass in E |
| Prisma v7 drift | Use `PrismaNeon` (WebSocket — `$transaction` works; never `PrismaNeonHttp`); import from `@/generated/prisma/client` |
| `statementRole` silently dropped | Three hops: client body + zod schema + `data` object; round-trip test on apply |
| Date/timezone pitfalls | `Transaction.date` = UTC calendar day; raw SQL uses `to_char(col AT TIME ZONE 'UTC', …)`; bank dates are already midnight UTC |
| `build:capabilities --check` failure | Sidecars for both new pages; run the check before finishing C |
| Dropdown clipping in the rail | `PortalDropdown` inside scroll containers |
| Pg tests hitting shared data | Config enforces loopback + `_test` suffix; never point at the Neon dev branch |
| Build B slip (PRD §8 fallback) | Preview via MCP + accountant workbook = exact figures for the lender's template; nothing wasted |
| Credential exposure | Rotate the Neon credential before H4 — precondition, not optional |
| Stale `previewHash` 409s during dev | Expected contract; reload the preview and retry |

## 9. Progress tracker

| Checkpoint | Status | Evidence | Date |
|---|---|---|---|
| A — Schema + pure core | ☑ complete | `docs/checkpoint-a-interim-financial-statements-report.md`; 79 new tests green (gates 1–10, 15), lint clean, schema additive not pushed | 2026-12-03 |
| B — Loader + service + API | ☑ complete (postgres suite runs in CI; no local PG) | `docs/checkpoint-b-interim-financial-statements-report.md`; unit + build green, new disposable-PG job | 2026-12-03 |
| C — App surface | ☑ complete (manual click-through pending) | `docs/checkpoint-c-interim-financial-statements-report.md`; capabilities check green, build green | 2026-12-03 |
| D — Exports + MCP | ☑ complete | `docs/checkpoint-d-interim-financial-statements-report.md`; 16/16 gates covered, byte-identity green | 2026-12-03 |
| E — Hardening + enablement | ☑ code complete; owner flag enabled (Fly secrets deployed, runtime env verified) — H3/H5 pending owner | `docs/checkpoint-e-interim-financial-statements-report.md`; local sweep green, 16/16 gates covered | 2026-12-03 |

| Human gate | Status | Date |
|---|---|---|
| H1 — PRD §9 answers | ☐ pending | |
| H2 — db:push confirmed | ☑ complete (additive DDL verified in Neon) | 2026-12-03 |
| H3 — Data track complete | ☐ pending | |
| H4 — Deploy approved | ☑ approved; pushed to `main`; CI + Fly deploy verified green (`gh run list`). Neon credential rotation deferred by owner. | 2026-12-03 |
| H5 — Issued to lender | ☐ pending | |
