# Checkpoint B report — Splits everywhere (Phase 2)

**Date:** 2026-12-07 · **Core commits:** `2e339a0` (service/routes/MCP/tax close/refusals), `45a748d` (statements/widgets/pivot/export/agent tools), `bf4d6e7` (mid-checkpoint handover); **completion commits:** `572e776` (MCP docs/parity), `1ec669c` (UI drawer), `a8617b2` (disposable-Postgres suite + CI), `397d328` (gate-3 inventory + remaining readers), `0784a99` (lint baseline) · **Runtime:** Node 20.20.2
**Status:** complete locally; **deployed to production as v330 on 2026-12-07 (session #8)**; **`LEDGER_SPLITS_ENABLED=1` enabled 2026-12-07 (session #9) — global, owner-accepted; H5 pending** — see the addendum at the end.

This is Checkpoint B of [`roadmap-accounting-depth-phase-two.md`](./roadmap-accounting-depth-phase-two.md) §3: one ledger-line truth for every surface, split edits guarded, allocations referencing split lines. The mid-checkpoint record is [`handover-2026-12-07-checkpoint-b.md`](./handover-2026-12-07-checkpoint-b.md); this report closes its remaining items 1–5.

## Deliverables (vs roadmap §3 Checkpoint B scope)

| Scope bullet | Status | Where |
|---|---|---|
| `GET \| PUT \| DELETE /api/transactions/[id]/splits` with CAS, one transactional write, parent lock date | Done | `src/lib/ledger/splits-service.ts`, `src/app/api/transactions/[id]/splits/route.ts` (`2e339a0`) |
| Refusals wired: rules apply + rules agent, inline edits, `update_transaction`, change sets, property intents, movement matching, reset-categories, category/project deletes | Done | `409 HAS_SPLITS` everywhere; payee cascades have no cascade at HEAD (payees only store `defaultCategoryId`) |
| Classification: split expansion preprocessing; maps keyed by line; `ALLOCATION_IGNORES_SPLITS` for legacy allocations on split rows | Done | `src/lib/financial-statements/load.ts`, `classify.ts` (`45a748d`) |
| Tax close: one allocation line per split line, `sourceSplitRevision`, stale on split edit | Done | `bulk-allocate.ts`, `allocation-batches.ts`, `allocation-staleness.ts`, `report.ts`, `service.ts` (`2e339a0`) |
| Ledger-line migration of every §3.9 aggregator (`project financials` included) | Done | statements/widgets/pivot/export/agent tools (`45a748d`); `/projects/[slug]/financials` and the agent analyze route migrated in `397d328`; `studio-kpis` reads no Transactions |
| Gate-3 inventory check | Done | `src/lib/ledger/aggregation-inventory.test.ts` (`397d328`): scans non-test files for `.transaction.findMany`/`.groupBy`/raw `"Transaction"` and fails on any file without an explicit registry classification (migrated / display-only / amount-time-only / exempt + reason); stale entries fail too |
| MCP: `get_transaction_splits` (read), `set_transaction_splits` (owner-stated; `expectedSplitRevision` + idempotency key); output schemas, `finance-mcp.md`, `mcp-product-parity.md` | Done | tools behind `LEDGER_SPLITS_ENABLED`; docs + catalog/owner-isolation/CAS/replay tests in `572e776` |
| UI: split drawer in `/transactions` (+ capability sidecar), owner-facing names | Done | `src/components/transactions/split-drawer.tsx`, `split-line-row.tsx`, row affordance; capability sidecar updated, index regenerated (`1ec669c`) |
| Disposable Postgres suite: CAS → 409; locked write blocked; foreign → 404; cross-surface parity; stored snapshot goldens | Done | `src/lib/ledger/splits-postgres.ts`, `vitest.splits-postgres.config.ts`, CI step (`a8617b2`) |
| `LEDGER_SPLITS_ENABLED` gates editor/write APIs only; totals unchanged with the flag off | Done | pinned below; catalog test asserts exactly +2 tools when on and an unchanged 23-tool base when off |

## Pinned decisions (do not contradict)

From the mid-checkpoint handover (`bf4d6e7`), still in force:

1. `DELETE /splits` = unsplit; survivor = sole line or `keepLineId`; must equal the parent amount; multi-line without `keepLineId` → 400; unsplit row → no-op.
2. Split-write idempotency is natural-key (CAS + state equivalence); `idempotencyKey` validates only (the `applyMovementMatch` precedent).
3. Writes gated by `LEDGER_SPLITS_ENABLED` (HTTP PUT/DELETE 404; MCP tools hidden); GET/reads/expansion always work; totals never depend on the flag.
4. A "split-aware" allocation set = every line carries `splitId`; a legacy set on a split row applies transaction-level and warns `ALLOCATION_IGNORES_SPLITS`; a split-aware set must cover every split exactly or is ignored with a loader note.
5. Bulk allocation is all-or-nothing per split transaction; one `AllocationSet` per transaction holds all its lines; `sourceSplitRevision` recorded; derived category/project null for split-aware sets; allocation `sortOrder` = the split's order.
6. Fingerprint indices 8/9/10 = splitId/splitRevision/splitSortOrder (append-only); `previewVersions` stay transaction-keyed.
7. `StatementRowInput.lineId`/`splitId` optional; maps renamed `*ByLineId`; lookups keyed `lineId ?? transactionId`.
8. Digest/snapshot formats unchanged; `taxMapVersion` unchanged; stored snapshots are never recomputed.
9. Export workbook adds Line ID/Split ID columns only when splits exist; exceptions dedupe per transaction + code.
10. Widget category/non-deductible filters moved in-memory per line (`widgets/line-filters.ts`).
11. Pivot reads `"LedgerLine"`; `id` = lineId; tags join `"Transaction"`.
12. `docs/sql/split-sum-guard.sql` is the R6.1 database enforcement (deferred constraint trigger, `SPLIT_SUM_MISMATCH`).

Decisions made while completing the checkpoint:

13. **Split state output schema.** `get_transaction_splits`/`set_transaction_splits` serialize `splits[].workspaceId` (round-trip source for the write input); the list-row `splits[]` keeps resolved `projectId`/`projectName`. The advertised `outputSchema` now uses a dedicated `splitStateLine` instead of the list-row `splitLine` — the dark code shipped in `2e339a0` advertised the wrong shape (`workspaceId` serialized vs `projectId`/`projectName` schema) and a typed client would have failed validation.
14. **MCP error mapping.** `SplitServiceError` is mapped to its owner-facing message like `TaxCloseServiceError`/`PropertyChangeError`/etc., so `Record not found.`, `SPLIT_REVISION_CONFLICT` ("Splits changed since revision …") and locked-period texts reach the agent instead of the generic failure.
15. **Project financials and the agent analyze route are part of the ledger-line migration.** The `/projects/[slug]/financials` page reads the lines that carry the project (split parents are unassigned while split); the `/api/agent/analyze` top-category/project spend reads lines too. This supersedes the mid-checkpoint note that the project financials page was not migrated.
16. **Tax-warnings scanning is registered `exempt`** in the inventory with the explicit reason "guardrail scan only, no totals; line-level warning parity is outside the §3.9 inventory". §3.9 does not list it; it remains an observation for a future checkpoint (warnings on split lines could differ from the statements' line-level warnings).
17. **The splits suite applies `docs/sql` itself** (`period-lock-guard.sql`, `ledger-line-view.sql`, `split-sum-guard.sql`) after `prisma db push`, so CI needs no extra SQL step for it and reruns exercise the scripts' idempotency.

## Deviations and notes

- **DELETE semantics, natural-key idempotency, all-or-nothing split batches, legacy-allocation suppression in classification, digest-format decisions** are the part-1 pinned decisions above (recorded here per the roadmap's report requirement; no change after review).
- **CI "Validate raw SQL" step now applies `docs/sql/ledger-line-view.sql`** after `prisma db push` — the pivot raw SQL reads the view and `pnpm validate:sql` fails without it (local sweep: 23 queries OK with the view).
- **DDL rehearsal (roadmap exit criterion).** The criterion asks for a temp Neon branch. No Neon MCP was available during the completion sweep; the DDL was rehearsed on a disposable local PostgreSQL 17 instead. In session #7 prep the Neon MCP became available again (read-only production check: 78 tables, no `TransactionSplit`/`LedgerLine`, branch ready), the exact delta script `docs/sql/phase-two-prod-expand.sql` was generated with `prisma migrate diff`, and the revised rehearsal passed: v329-equivalent schema → expand script → `migrate diff` **empty** vs the HEAD datamodel; guards + view applied; the splits suite **9/9** on the evolved schema; table/view/triggers confirmed. **The temp-Neon-branch rehearsal and the H2 apply are the first steps of the execution handover and still require the owner per step.**
- **The `allocation-batches-postgres`/`phase-one.postgres` suite requires `docs/sql/period-lock-guard.sql` installed after db push** (it fails with its own explicit "guard is not installed" error otherwise). It is not a CI step; the local sweep applied the guard first.
- Payee category cascades: **no cascade exists at HEAD** (payees only store `defaultCategoryId`) — nothing to wire, as noted in the mid-checkpoint handover.

## Verification evidence (2026-12-07, Node 20.20.2)

| Check | Command | Result |
|---|---|---|
| TypeScript | `pnpm exec tsc --noEmit` | clean after every unit and at completion |
| Lint | `pnpm lint` | 0 errors, 86 warnings (the Checkpoint A baseline; two part-2 warnings fixed in `0784a99`) |
| Full suite | `CI=true pnpm vitest run --no-file-parallelism` | **113 files / 1,333 tests passed** (Checkpoint A: 112/1,321; +inventory +render golden +9 MCP splits tests) |
| Timezones | `pnpm test:tz` | 115 passed (LA + Auckland) |
| Capabilities | `pnpm run build:capabilities --check` | 51 capabilities, no missing sidecars, generated index unchanged |
| Build | `DATABASE_URL=… DIRECT_URL=… pnpm build` | exit 0, "Compiled successfully" |
| Raw SQL | `pnpm validate:sql` (view applied) | 23 raw queries OK |
| Disposable PG — statement goldens | `pnpm test:financial-statements-postgres` | 16 passed (incl. new stored legacy 2026.1 byte-identity) |
| Disposable PG — splits | `pnpm test:splits-postgres` | 9 passed (CAS/replay/unsplit, lock guard + trigger, foreign 404, Σ trigger, view byte-identity, cross-surface parity, stored statements + tax-close goldens) |
| DDL rehearsal (session #7 prep) | v329 schema → `docs/sql/phase-two-prod-expand.sql` → `prisma migrate diff` vs HEAD → guards/view → splits suite | **empty diff** (end-state equivalence); 9/9 suite green on the evolved schema |
| Disposable PG — ledger change sets | `pnpm test:ledger-postgres` | 31 passed |
| Disposable PG — obligations | `pnpm test:obligations-postgres` | 5 passed |
| Disposable PG — allocation batches + phase one | `pnpm test:allocation-batches-postgres` (guard applied) | 14 passed |
| Disposable PG — property changes | `pnpm test:property-postgres` | 17 passed |
| Flags off | `flyctl secrets list -a backoffice-ai` | `LEDGER_SPLITS_ENABLED` absent (no flag change in this checkpoint) |
| Catalog with flag off | `finance.test.ts` | 23 tools; the flag on adds exactly `get_transaction_splits` + `set_transaction_splits` |

Commit order this session: `572e776` (MCP docs/parity + refusal mapping + schema fix) → `1ec669c` (UI drawer) → `a8617b2` (splits suite, CI, goldens) → `397d328` (gate-3 inventory + financials/analyze migration) → `0784a99` (lint) → this docs commit. Tree clean; nothing pushed.

## Discipline checks

- **No push, no deploy, no flags.** All work is local commits on top of the mid-checkpoint handover (`bf4d6e7`); pushing `main` would deploy as v330 and awaits H4. `LEDGER_SPLITS_ENABLED` is not set on Fly.
- **No production or shared database touched.** Every database operation ran against disposable local PostgreSQL 17 databases (schema pushed fresh, scripts applied); the production Neon branch was never contacted.
- **Flag-off behavior unchanged.** Reads and totals expand splits regardless of the flag; the default MCP catalog is 23 tools; the split editor, split writes and the split tools are absent when off.

## Open items / handoff

1. **H2 (owner):** rehearse the additive DDL on a **temp Neon branch**, then apply it to production with the owner's step confirmation; reapply the three idempotent `docs/sql` scripts immediately after the DDL. The prepared delta and the exact Neon MCP runbook live in [`handover-2026-12-07-deploy-execution.md`](./handover-2026-12-07-deploy-execution.md) (`docs/sql/phase-two-prod-expand.sql`).
2. **H4 (owner):** deploy (push `main` → CI + Fly) and enable `LEDGER_SPLITS_ENABLED` for the owner; reconnect MCP clients afterwards (catalog gains two tools; a first reconnect can time out — retry). H5 review on real data follows.
3. **Follow-up observation:** tax-warning evaluation remains transaction-level (registered `exempt` in the inventory); line-level warning parity is outside the §3.9 inventory and could be revisited in a later checkpoint.
4. Checkpoint C (debt payment splits) is next in the recommended sequence; it builds on the split service, the bulk-batch pattern and this suite's fixtures.

## Addendum — deployment executed (session #8, 2026-12-07)

Checkpoint B is live as **v330** (`da77be2`); `LEDGER_SPLITS_ENABLED` remains unset. Full run: [`handover-2026-12-07-deploy-execution.md`](./handover-2026-12-07-deploy-execution.md) execution record and [`handover-2026-12-06.md`](./handover-2026-12-06.md) session #8.

- **H2:** temp-Neon-branch rehearsal on real data passed (expand 15/15; verification `t / t / 1 / 1 / 0 / 0`); production DDL applied (expand + the three idempotent scripts in order) with the same verification.
- **Pre-push discovery:** one pre-existing NaN-amount row (`d705184e…`, 2022-06-29) would have made the v330 pivot fail for its owner. Fixed by a NaN guard in `ledger-line-view.sql` (NULL `amountCents`, row stays visible) + a disposable-PG regression test — `pnpm test:splits-postgres` is now **10/10**. The row was repaired via MCP `update_transaction` (owner-chosen provisional value; totals shifted exactly 300.00).
- **H4:** pushed `da77be2`; CI green (4m20s incl. `validate:sql` with the view and all four PG suites); Fly **v330** deployed. Smoke: health ok; totals unchanged (`-5,430,162¢`); app reads ok; MCP clients need one reconnect after the `list_transactions` output-schema widen.
- **Still open:** H5 on real data — checklist in [`handover-2026-12-08-splits-enabled.md`](./handover-2026-12-08-splits-enabled.md); the tax-warning observation and Checkpoint C stand as above.
- **Session #9 (2026-12-07/08):** the flag was enabled — **global scope, owner-accepted** (production is multi-tenant; this flag has no allow-list) — splits live; totals verified unchanged (net `-23,232.08` / count `5,100`); catalog at 25 tools. H5 review pending.
