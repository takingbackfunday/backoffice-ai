# Checkpoint C — Debt payment splits: report (in progress)

**Status:** Core + service + routes + MCP + review page landed locally 2026-12-08 (sessions #10). H2 prod step applied 2026-12-08 (owner-confirmed exact SQL; migration `83d8b9c9-589b-4eb9-b6be-c8e5747e0d5b`, 7 additive statements rehearsed on a temp branch first; guards reapplied period-lock → ledger-view → split-sum; owner totals unchanged 5,100 / -23,232.08), then stack pushed/deployed. CI gate-3 stale-registry fix (`da8f69c`) green; Gap-2 closeout then landed locally: owner-entered FIXED-split entry (service/batch/MCP/routes) + payment-rule panel UI on the assets/debts step (no DDL). Remaining: the attended real-debt round-trip once H1c statements exist (H5). Writes ride `LEDGER_SPLITS_ENABLED` (already on).

## Design decision: batch host

**New `DebtSplitBatch` store modeled on AllocationBatch** (own table + retired-request barrier; fingerprint/seal via `reviewVersion`; 30-min expiry, purge/retire, owner erasure; serializable transactions), rather than extending the C2 ledger-change-set store. Rationale: C2's sealed payload, `payloadEntries` abstraction and browser review are category/project-shaped (its `resolveRows` even refuses split rows with 409 HAS_SPLITS), so debt-split lines would force invasive changes into shipped, heavily-tested machinery. The allocation-batch pattern already proves the exact governance needed here (stored intent, CAS review, MCP resolution only under `MCP_DIRECT_APPROVAL_ENABLED`), and applying a batch is atomic: the claim plus every payment's split write (new tx-scoped `setTransactionSplitsInTx`) commit or roll back together.

Verification is recompute-based: review/resolve re-run the preview from live DB state and require it to reproduce the sealed lines exactly, plus per-row fingerprints (updatedAt/amount/description/splitRevision). Any drift — anchor, rate, rule, payment edit — makes the batch stale and writes nothing.

## Delivered

- **Pure core** (earlier): `src/lib/debts/payment-splits.ts` — anchored windows, declining-balance shares scaled to window interest (largest remainder), odd-payment flag with excess-as-principal, 1098 true-up, owner fixed-split mode.
- **Rule service** (`service.ts`): owner-scoped rule upsert/get/delete (≥1 matcher required; account/payee/categories/workspace ownership enforced; lease-like creditor/collateral refused), preview from DB anchors + matched editable unsplit outflows.
- **Batch service** (`split-batches.ts` + `policy.ts`): propose (idempotent by requestId + canonical-lines hash, quota, seal), review with staleness, atomic resolve apply/discard, status, retire/erase.
- **Routes:** `GET|PUT|DELETE /api/finance/debts/[debtId]/payment-rule`, `POST …/payment-rule/proposals`, `GET /api/debts/split-batches/[id]`, `POST …/resolve` — all 404 while `LEDGER_SPLITS_ENABLED` is off.
- **UI:** batch review page `/transactions/debt-split-batches/[id]` (+ capability sidecar). Payment-rule panel on the financial-statements assets/debts step (Gap-2 closeout): rule form, anchored preview, owner-entered fixed-split grid (principal per payment, interest derived), propose → review-page link. Read-only preview route added (`POST …/payment-rule/preview`, incl. `matchedOnly` listing for fixed entry).
- **MCP:** `preview_debt_payment_splits` + `propose_debt_payment_splits` under the splits flag; `get_/resolve_debt_payment_split_batch` additionally under `MCP_DIRECT_APPROVAL_ENABLED=1`. Docs + parity inventory updated; gate-3 registry classifies the new readers.

## Pinned semantics

- **Lease refusal:** rule creation refuses lease-like creditor/collateral; preview/propose refuse when any matched payment memo mentions a lease.
- **Matching** excludes already-split, bill/invoice-linked (non-editable) and inflow rows; >200 matched payments refuses (narrow the matchers).
- **Anchored or owner-entered FIXED via service:** supplying `fixedSplits` forces FIXED mode (anchors/rate not consulted, Σ validated per payment by the pure core, lease-memo refusal applies); stored in the sealed payload meta so review/resolve recompute the identical preview. Without either, the preview refuses.
- `excessAsPrincipal` defaults true and is stored in the batch meta; resolve recomputes with the stored value.
- Interest 1098 entry is read from `Debt.interest1098` JSON for the last matched payment's year.

## Evidence

- Pure core: 12 tests (6.125% declining balance, scaling, odd/excess, true-up, fixed mode, refusals).
- Disposable PG (`test:debt-splits-postgres`, 6 tests, green locally; CI step added): rule CRUD/isolation, anchored preview `[61250, 61052, 60853]` interest on the canonical fixture, lease refusal, propose→replay→review→apply (lines carry `debtId` on principal, parent cleared), stale-after-edit writes nothing, discard + foreign-batch 404.
- MCP suite: splits exposure now 27 tools (debt preview/propose join under the splits flag); parity inventory updated for the review page.
- Lint clean; production build green. **H2 applied 2026-12-08** before push: `DebtSplitBatchState` enum + `DebtSplitBatch` + `RetiredDebtSplitBatchRequest` tables (no FKs, mirroring `AllocationBatch`), guards reapplied, prod columns/indexes verified, owner totals byte-identical post-DDL.

## Remaining (exit criteria left)

- ~~H2: prod `DebtSplitBatch` + `RetiredDebtSplitBatchRequest` DDL~~ — done 2026-12-08 (see Evidence).
- ~~UI: payment-rule panel on the debts surface~~ — done (Gap-2 closeout, local).
- ~~Owner fixed-split entry (no-anchor path) API/UI~~ — done (Gap-2 closeout, local; MCP preview/propose accept `fixedSplits`).
- H1c: dated vehicle-loan statements/balances + 1098 entries → attended propose→approve→read-back on the real debt (H5), incl. browser panel.
