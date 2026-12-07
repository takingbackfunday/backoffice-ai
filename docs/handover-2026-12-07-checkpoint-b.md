# HANDOVER — Checkpoint B (Splits everywhere) — mid-checkpoint session handover

**Date:** 2026-12-07 · **Repo:** `~/backoffice-ai` (takingbackfunday/backoffice-ai) · **Branch:** `main`, clean tree
**Local commits (unpushed):** `2e339a0` (splits service/routes/MCP/tax close/refusals), `45a748d` (statements/widgets/pivot/export/agent tools) — on top of the Checkpoint A commits (5 ahead of origin as of session start, now 7).
**Live state:** v329 (`e59f467`) untouched; no push, no deploy, no flag enablement; `LEDGER_SPLITS_ENABLED` still unset everywhere. Node 20.20.2 verified via nvm.
**This is a mid-checkpoint handover:** Checkpoint B is NOT complete. Do not update the roadmap tracker or `docs/handover-2026-12-06.md` until the remaining items below are done.

## What is done (committed, locally verified)

### Commit `2e339a0` — split service, routes, MCP, tax close, writer refusals

- **Service** `src/lib/ledger/splits-service.ts`: the one write path. Owner-scoped; CAS on `expectedSplitRevision` (`409 SPLIT_REVISION_CONFLICT`); natural-key idempotent replay (revision advanced exactly once + identical state — `idempotencyKey` validated, not stored, mirroring `applyMovementMatch`); lock guard on the parent date (`assertDatesUnlocked`); one transaction: conditional parent update (clear on split / promote on unsplit) + line replace; foreign ids → 404; matched movement legs refused (`409 MATCHED_MOVEMENT`); DB trigger errors map to `409 SPLIT_SUM_MISMATCH`.
- **Routes** `src/app/api/transactions/[id]/splits/route.ts`: `GET` (always available), `PUT`/`DELETE` gated by `LEDGER_SPLITS_ENABLED` (404 when off). `DELETE` = unsplit: survivor is the only line or `keepLineId`; it must equal the parent amount to promote; multi-line without `keepLineId` → `400 SPLIT_UNSPLIT_CHOICE_REQUIRED`; DELETE on an unsplit row is a no-op.
- **Flag** `src/lib/ledger/splits-config.ts` (`LEDGER_SPLITS_ENABLED === '1'`).
- **MCP**: `get_transaction_splits` (read) + `set_transaction_splits` (owner-stated; `amount` decimal strings per line, `expectedSplitRevision`, `idempotencyKey`), both behind `ledgerSplitsEnabled()` so the default catalog is unchanged; `list_transactions` rows now carry `splits[]` (lineId, amount, categoryId, projectId/projectName, debtId, sortOrder, notes); `summarize_transactions` filters category/project at ledger-line level (in-memory path, 50,000-row guard); `update_transaction` refuses category/amount edits on split rows (`409 HAS_SPLITS`); output schemas + titles updated. `src/lib/mcp/ledger-splits-data.ts` is the new tool module.
- **Writer refusals (409 HAS_SPLITS / skip-and-report)**:
  - inline PATCH `src/app/api/transactions/[id]/route.ts` — category/legacy label/workspace/amount changes refused when splits exist;
  - change sets `src/lib/finance/ledger-change-sets/service.ts` — `resolveRows` refuses (covers propose v1/v2 + apply verification);
  - property-change intents `src/lib/finance/property-changes/service.ts` — `resolveRow` refuses (preview + apply);
  - movement matching both directions: `applyMovementMatch` refuses split legs; the split service refuses matched legs;
  - rules apply `src/app/api/rules/apply/route.ts` — category/project patches skipped on split parents; response gains `splitSkipped: { count }`;
  - payee category cascades: **no cascade exists at HEAD** (payees only store `defaultCategoryId`); nothing to wire — note this in the report if still true at completion;
  - reset-categories clears `TransactionSplit.categoryId` before deleting categories; category delete counts split references; project delete refuses while splits reference it (Restrict FKs).
- **Tax close**:
  - `allocation-staleness.ts`: staleness also when `sourceSplitRevision != row.splitRevision`.
  - `bulk-allocate.ts`: sources may be split lines (`splitId`, `splitSortOrder`, `splitRevision`); fingerprint extended (indices: 8 = splitId, 9 = splitRevision, 10 = splitSortOrder — indices 0–7 unchanged); derivation is **all-or-nothing per transaction for split rows** (one exception entry per tx, from the first failing line in lineId order); groups count lines.
  - `bulk-allocation-preview.ts`: loads splits for requested rows; builds per-line sources (line category/project/deposit); `previewVersions` stay **transaction-keyed** via `transactionPreviewVersions()` (aggregate hash of the tx's line versions); candidates gain `lineId`/`splitId`.
  - `allocation-batches.ts`: propose checks the aggregate versions; `applyRows` groups rows by transaction → **one AllocationSet per transaction**, lines carry `splitId` + the split's `sortOrder`, set records `sourceSplitRevision`, `derivedCategoryId/WorkspaceId` null for split-aware sets; `revertRows` copies `splitId`/`sortOrder`/`sourceSplitRevision` and strips splitIds when the row is no longer split; FOR SHARE lock ids deduped.
  - `report.ts`: tx select gains `splitRevision` + `splits`; `allocationCoversSource()` accepts split-aware sets only when every split line is covered exactly (legacy sets still sum to the parent); staleness passes `splitRevision`.
  - `service.ts`: `listCloseTransactions` returns `splitRevision` + `splits[]` and allocation lines carry `splitId`; `applyMovementMatch` refuses split legs.
- **DDL** `docs/sql/split-sum-guard.sql`: idempotent deferred constraint trigger enforcing Σ split lines = parent amount (also guards `UPDATE OF amount` on `Transaction`); raises `SPLIT_SUM_MISMATCH` (SQLSTATE `P0001`).
- Test fixtures updated so existing suites pass: `src/lib/mcp/finance.test.ts` (+`transactionSplit` mocks, `splits: []` fixtures, line-aware summarize expectations), `src/lib/tax-close/service-close.test.ts`.

### Commit `45a748d` — line-aware statements, widgets, pivot, export, agent tools

- **Statements** `src/lib/financial-statements/`:
  - `load.ts`: selects `splits` + `splitRevision`; `toLineRows()` expands (unsplit → one line; **a valid legacy transaction-level allocation on a split row suppresses expansion** → one parent-level row flagged `allocationIgnoresSplits`; otherwise one row per split with the split's category/project); `allocationsByLineId` (split-aware sets must cover every split line exactly or are ignored with a note; legacy sets keep the parent-sum check); movement matches skip legs with splits; `ROW_CAP` now counts lines (messages say "ledger lines").
  - `classify.ts`: maps renamed `allocationsByLineId`/`movementMatchesByLineId`; lookups keyed by `row.lineId ?? row.transactionId`; rule 1 unchanged otherwise; `ALLOCATION_IGNORES_SPLITS` warning raised for the legacy-on-split case (row flag + line warning + warning entry); cross-line warning map keyed `transactionId:splitId`.
  - `types.ts`: `StatementRowInput.lineId?/splitId?/allocationIgnoresSplits?`, `ClassifiedLine.splitId?`, `StatementWarningCode + 'ALLOCATION_IGNORES_SPLITS'`; `preview.ts`/`service.ts` field renames (digest collection renames only — formats unchanged); `readiness.ts` warning-step entry; `role-batch.ts` locked-impact counts split lines by category.
  - `classify-step.tsx`: warning label added.
  - Test fixtures mechanically renamed (`classify.test.ts`, `balance-sheet.test.ts`).
- **Widgets**: `src/lib/widgets/line-filters.ts` (in-memory `categoryValueMatch` / `isDeductible` mirroring the old Prisma filters); `data-fetcher.ts`, `api/widgets/kpi/route.ts`, `networth/route.ts`, `cashflow/route.ts` expand lines and filter per line (KPI + cashflow keep the non-deductible exclusion per line; net-worth net totals unchanged).
- **Pivot** `api/pivot/route.ts`: raw SQL now reads `"LedgerLine"` (tags joined from `"Transaction"`); `id` = lineId; `PivotRow.splitId?`. **This makes `pnpm validate:sql` require the view to exist in the validation database — CI/local steps must apply `docs/sql/ledger-line-view.sql` after `prisma db push` (not yet wired).**
- **Accountant export** `src/lib/mcp/finance-report.ts`: one `ExportRow` per ledger line with the split's own category/project; `lineId`/`splitId` on rows; Line ID/Split ID workbook columns appear **only when splits are present** (unsplit exports byte-identical); exceptions deduped per transaction+code.
- **Agent tools** `src/lib/agent/finance-tools.ts`: `agentLedgerLines()` helper; `aggregate_transactions`, `get_projects` (rewritten from per-project aggregates to line sums), `compare_periods`, `detect_anomalies`, `query_transactions`, `search_transactions` are line-aware. Amount/time-only aggregations (`get_time_series`, `get_payees` spend, `get_tags_summary`, `get_recurring_payees`, `compute_runway`, `get_tax_estimate`) intentionally left transaction-level: Σ lines = parent, so totals are invariant; their `amount` filters stay transaction-level. Studio KPIs (`studio-kpis.ts`) reads no Transactions — no migration needed (record in report).

### Verification evidence so far (Node 20.20.2)

- `pnpm exec tsc --noEmit` clean after each unit.
- Targeted suites green: tax-close (`bulk-allocate`, `report`, `service`, `service-close`, `movements`), MCP (`finance.test.ts`, `finance-report.test.ts`, `tax-close-data.test.ts`), all 8 `financial-statements` files (90 tests), widgets/pivot engine (12 files / 212 tests in the final combined run).
- Full suite / lint / tz / build / validate:sql / disposable-PG suites: **not yet run** for part 2 (do in the completion sweep).

## Remaining work (precise list — do in this order)

1. **MCP docs + catalog parity**
   - `docs/finance-mcp.md`: add a "Ledger splits" section (flag, read/write contract, one call example each) and a sentence in the Ledger review table/paragraph; mention `list_transactions` `splits[]` and the `update_transaction` refusal.
   - `docs/mcp-product-parity.md`: keep the `<!-- mcp-inventory -->` table **exact**; follow the tax-close pattern — the two tools are flag-gated (`LEDGER_SPLITS_ENABLED=1`) and go in the Ledger row's Gaps prose, **not** enumerated (the parity test compares the table against the default catalog; do not stub the flag on in that test).
   - `src/lib/mcp/finance.test.ts`: add a case that `LEDGER_SPLITS_ENABLED=1` exposes exactly `get_transaction_splits` + `set_transaction_splits` (and off hides them); add owner-isolation/CAS/replay cases against the mocked prisma (`transactionSplit` mocks already exist).
2. **UI split drawer in `/transactions`** (flag-gated editor; the view/data always correct)
   - `src/app/transactions/page.tsx`: include `splits` in the initial findMany; pass `splitsEnabled={process.env.LEDGER_SPLITS_ENABLED === '1'}` to `TransactionTable`; `/api/transactions` list route: add `splits` to its include for consistency.
   - New `src/components/transactions/split-drawer.tsx` (components ≤ 400 lines; `PortalDropdown` for dropdowns): GET state → line editor (signed decimal inputs → cents, category/workspace/debt pickers from existing props, notes) → PUT with `expectedSplitRevision`; 409 `SPLIT_REVISION_CONFLICT` → reload prompt; "remove split" → DELETE with `keepLineId` when multi-line; owner-facing names primary, raw IDs only as `title` attributes (2026-12-06 convention); show `splitRevision` staleness handling.
   - Row affordance in `src/components/transactions/rows/transaction-row.tsx` (indicator/button + optional sub-rows), keep `transaction-row.test.ts` green.
   - Update `src/app/transactions/page.capabilities.ts`, then `pnpm run build:capabilities` (regenerates the committed index; `--check` must pass).
3. **Disposable-Postgres suite** (new `vitest.splits-postgres.config.ts`, mirror `vitest.ledger-postgres.config.ts`: explicit loopback URL, explicit port, database name ends `_test`, new env var e.g. `SPLITS_TEST_DATABASE_URL`; `package.json` script `test:splits-postgres`)
   - Suite: apply `docs/sql/period-lock-guard.sql` + `docs/sql/ledger-line-view.sql` + `docs/sql/split-sum-guard.sql` after `prisma db push`; tests: CAS conflict → 409; locked-period split write blocked (PeriodLock + service guard + trigger); foreign transaction/category/workspace/debt → 404; **cross-surface parity fixtures** (loadLedgerLines ≡ `"LedgerLine"` view byte-identical; statements category/project totals ≡ accountant export ≡ tax-close property totals ≡ pivot SQL ≡ summarize filters); **gate 4 goldens** — legacy `2026.1`/`2026.2` stored statements payloads and stored tax-close snapshots render byte-identically (find/extend the goldens in `src/lib/financial-statements/service.postgres.ts` and `render.test.ts`); Σ trigger rejects a direct partial write at commit.
   - `.github/workflows/ci.yml`: add the suite beside the three existing Postgres steps; **also patch the "Validate raw SQL against schema" step to apply `docs/sql/ledger-line-view.sql` after `prisma db push`** (the pivot query now needs the view).
4. **Gate-3 inventory check**: new colocated test (e.g. `src/lib/ledger/aggregation-inventory.test.ts`) that scans `src/` non-test files for `transaction.findMany`/`groupBy`/raw `"Transaction"` and fails on any file not in an explicit registry with a classification: migrated (ledger lines) | display-only (includes `splits`) | amount/time-only (Σ invariant, reason) | exempt (imports/dedup/debug). Use the file list from the exploration report (32 files) as the seed.
5. **Local sweep + report**
   - `pnpm lint` (fix new warnings), `CI=true pnpm vitest run --no-file-parallelism` (full), `pnpm test:tz`, `pnpm run build:capabilities --check`, `DATABASE_URL=… DIRECT_URL=… pnpm build`, `pnpm validate:sql` against a pushed schema **with the view applied**, all four Postgres suites.
   - **DDL rehearsal**: Checkpoint B's exit criterion says rehearse on a temp Neon branch (prepare → temp branch → discard; no prod push). No Neon MCP was available in this session; if unavailable again, rehearse on a disposable local PG and record the deviation explicitly in the report.
   - `docs/checkpoint-b-phase-two-report.md` with: deliverables vs plan §3, evidence commands + results, pinned decisions below, deviations (DELETE semantics, natural-key idempotency, all-or-nothing split batches, legacy-allocation suppression in classification, digest-format decisions), open items.
   - Roadmap §9 tracker row B → complete; prepend a block to `docs/handover-2026-12-06.md`; commit locally (no push, no deploy, no flag).
6. **Do-not-forget checks before calling it done**
   - `LEDGER_SPLITS_ENABLED` is never set on Fly; default catalog unchanged (23 tools) — verify in `finance.test.ts`.
   - `docs/sql/*.sql` reapplied after every schema push (`split-sum-guard.sql` is new; `period-lock-guard.sql` + `ledger-line-view.sql` idempotent).
   - `pnpm validate:sql` passes only with the view present (CI fix above).

## Pinned decisions made this session (do not contradict)

1. `DELETE /splits` = unsplit; survivor = sole line or `keepLineId`; must equal the parent amount; multi-line without `keepLineId` → 400; unsplit row → no-op.
2. Split-write idempotency is natural-key (CAS + state equivalence); `idempotencyKey` validates only. Reuses the `applyMovementMatch` precedent.
3. Writes gated by `LEDGER_SPLITS_ENABLED` (HTTP PUT/DELETE 404; MCP tools hidden); GET/reads/expansion always work; totals never depend on the flag.
4. Allocation set "split-aware" = every line carries `splitId`; otherwise legacy (transaction-level). A legacy set on a split row applies transaction-level and warns `ALLOCATION_IGNORES_SPLITS`; a split-aware set must cover every split exactly or is ignored with a loader note.
5. Bulk allocation is all-or-nothing per split transaction; one `AllocationSet` per transaction holds all its lines; `sourceSplitRevision` recorded; derivedCategory/project null for split-aware sets; `sortOrder` on allocation lines = the split's order.
6. Fingerprint indices 8/9/10 = splitId/splitRevision/splitSortOrder (append-only). `previewVersions` stay transaction-keyed (aggregate of line versions).
7. `StatementRowInput.lineId/splitId` optional (fixtures compatible); maps renamed `*ByLineId`; classification lookups use `lineId ?? transactionId`.
8. Digest/snapshot formats unchanged (arrays, not split-aware keys, except natural lineIds in maps); `taxMapVersion` unchanged; stored snapshots are never recomputed.
9. Export workbook adds Line ID/Split ID columns only when splits exist; exceptions dedupe per transaction+code.
10. Widget category/non-deductible filters moved in-memory per line with predicates mirroring the old Prisma semantics (`widgets/line-filters.ts`).
11. Pivot reads `"LedgerLine"`; `id` = lineId; tags join `"Transaction"`.
12. `docs/sql/split-sum-guard.sql` is the R6.1 database enforcement (deferred constraint trigger, `SPLIT_SUM_MISMATCH`).
13. Project financials page and transactions list UI: not yet migrated (remain items 2 above); attribute the push date/session in the report.

## Environment / gotchas

- Node 20: `source ~/.nvm/nvm.sh && nvm use 20` before every command.
- Disposable PG: `initdb -D <tmp>/data -U postgres --auth=trust`, `pg_ctl -D <tmp>/data -o "-p 55432 -k <tmp>" -l <tmp>/server.log start`, `createdb`; stop and delete afterwards. No Docker on this machine.
- `pnpm validate:sql` needs a real `DIRECT_URL` with the schema pushed **and the idempotent `docs/sql` scripts applied**.
- Full local suite flake: `src/worker/takeover-observer.test.ts` under load — use `CI=true pnpm vitest run --no-file-parallelism`.
- MCP clients cache the catalog — reconnect after tool/flag changes (first attempt can time out; retry).
- Never `git push`, `fly deploy`, or set flags without owner approval; pushing `main` deploys via GitHub Actions.
