# SDD: Tax-Year Close — Rental + Freelance (Extensible Engine Proposal)

> **Proposal status (unbuilt):** The **Schedule C / freelance regime**, `TaxRegime` / `TaxMapVersion` registry, `InvoiceMatch`, `TimeInvoiceLink`, and `CoverageWaiver` models described below are **not implemented**. The rental (`SCHEDULE_E`) close core shipped separately (see `docs/finance-mcp.md` and `docs/tax-close-final-approval.md`).

**Status:** Proposed (unbuilt for Schedule C) · **Companion:** [PRD](./prd-rental-tax-close.md) · **Repo:** `~/backoffice-ai`

This document describes *how* one tax-close engine serves two regimes without duplicating the reconciliation, allocation, bridge, and freeze machinery. It does not relitigate the PRD's goals or the human-in-the-loop principle (PRD §5), which binds every tool below.

## 1. Architecture (shipped baseline + regime boundary)

Keep the imported bank row as the source of amount, currency, and account. A single **tax-close service** is shared by the app, the MCP, and the accountant export, so all three execute identical rules. The service is now parameterized by a **tax regime**; everything else is shared.

```
Bank statement / import ──→ Transaction (immutable source row)
                                  │
        ┌─────────────────────────┼──────────────────────────┐
        ▼                         ▼                          ▼
 StatementPeriod/Line      InvoiceMatch (freelance)   AllocationSet/Line
 (reconciliation)          (invoice ↔ payment)        (treatment + attribution,
        │                         │                     regime-validated)
        └─────────────────────────┴──────────────────────────┘
                                  ▼
                    Bridge + Report (disjoint buckets,
                    bucket names from regime registry)
                                  ▼
                    CloseSnapshot (immutable, hashed,
                    regime + basis + tax-map version)
                                  ▼
                       Workbook export (by snapshot ID)
```

**Already shipped:** pure core in `src/lib/tax-close/` (`reconcile.ts`, `allocate.ts`, `bridge.ts`, `snapshot.ts`, `movements.ts`, `types.ts`), service (`service.ts`), report/export (`report.ts`), Prisma models (`TaxClose`, `StatementPeriod`/`StatementLine`, `TimingItem`, `AllocationSet`/`AllocationLine`, `MovementMatch`, `CloseSnapshot`), and MCP tools gated by `MCP_TAX_CLOSE_ENABLED=1` (44-tool live catalog). **Studio foundation (separate, shipped):** `Job`, `TimeEntry`, `Quote`, `Invoice`, `ClientProfile` models with owner-scoped reads (`list_jobs`, `get_job`, `list_time_entries`, `list_quotes`, `get_quote`; `list_invoices`, `list_bills`, `list_work_orders`, `list_receipts`) and cost/margin redaction. The tax close **consumes** these reads; it does not duplicate or mutate them (quote/invoice writes stay in the app).

```
┌─ Engine (regime-agnostic, build once) ────────────────┐
│ reconcile · allocate · bridge · snapshot · movements   │
│ bulk apply · coverage audit · freeze gate · HITL audit │
└───────┬──────────────────┬────────────────────────────┘
        │ registry         │ registry
   SCHEDULE_E           SCHEDULE_C
   treatments, map,     treatments, map, basis,
   deposit buckets,     receivable buckets,
   statement recon      invoice matching, A/R
```

## 2. Data model

### 2a. Regime registry (new)

| Record | Purpose |
|---|---|
| `TaxRegime` *(new, small)* | `SCHEDULE_E`, `SCHEDULE_C` (extensible by row, not by deploy). Holds valid treatments, bucket names, required evidence types, and freeze-gate predicates per regime. |
| `TaxMapVersion` *(new)* | Versioned schedule-line mapping: category group → schedule ref + tax type, per regime. Snapshots pin the version used. |
| `TaxClose.regime`, `TaxClose.basis` *(new fields)* | Exactly one regime per close for its whole life; `basis: CASH \| ACCRUAL` (Schedule C; Schedule E is cash-only in this build). Changing either after any allocation exists is rejected — create a new close instead. |

### 2b. Shipped records, regime-aware changes

| Record | Change needed |
|---|---|
| `AllocationLine.treatment` | Extend enum per regime: rental keeps `rent_income / refundable_deposit / expense / excluded / unresolved`; freelance adds `service_income / receivable / deferred / expense / excluded / unresolved`. Validation checks the treatment **against the close's regime** — mismatch is a hard error. Add `invoiceId?` for freelance income lines. |
| `StatementPeriod` / `StatementLine` | Add **ingestion provenance** (source file hash, importer, uploaded-by). Shared by both regimes. |
| `MovementMatch` | Persist the write path (today `proposeMovementMatches` is pure). Shared. |
| `InvoiceMatch` *(new)* | Invoice ↔ payment links: `invoiceId`, `transactionId`, matched cents, partial remainder, reviewer, basis-aware recognition effect. Bank receipt + invoice never both book income — the match decides which, per `basis`. |
| `TimeInvoiceLink` *(new, schema prerequisite)* | `timeEntryId → invoiceId` link. Without it, unbilled time is not computable (documented gap in the Studio SDD). Required before any "unbilled" queue ships. |
| `CloseSnapshot` | Add `regime`, `basis`, `taxMapVersion`, `openItems`, `assumptions`, `waivers` — the cover memo travels with the artifact. |
| `CoverageWaiver` *(new)* | Owner-signed waiver for a missing/zero-activity account-month or an out-of-scope job/invoice. Turns "unexplained gap" into an explicit decision. |

All money in **integer cents**; mutations atomic per set; reads owner-scoped. Category groups additionally carry `regime` so a Schedule E group can never resolve inside a Schedule C close (today all 21 groups are `scheduleRef: E`).

### 2c. Invariants (robustness)

1. **One regime per close, forever.** No re-regiming; new regime = new close.
2. **Domain totals never merge.** Bank activity, invoice balances, and Studio time/quotes reconcile through links only — never summed. Enforced in tests, not just documented.
3. **Additive DDL only** (`prisma db push`); confirm before any schema change.
4. **Backfill is suggestion-only.** Existing category/project labels seed previews, never auto-apply.

## 3. Processing rules (shipped core — do not weaken)

1. **Reconcile by statement period.** Verify `opening + signed statement activity = closing`, match underlying entries, explain differences with itemized timing items. Netting alone is insufficient (an omitted debit and credit can cancel). Later imports flip reconciled periods to `needs_review`.
2. **Reconcile invoices (freelance).** Each invoice ends in exactly one state: matched to payment(s) (with remainders), open A/R, or waived. Recognition follows the close's `basis`; the engine never chooses a basis.
3. **Allocate in integer cents.** The active set sums to its source row in the same currency; remainders are explicit `unresolved` lines. Deposits (rental) and receivables (freelance, accrual) update their balances atomically with income. **Never infer a split from memo text alone.**
4. **Build a disjoint bridge.** Each line lands in exactly one bucket (candidate / excluded / unresolved); signed inflows and outflows tie to the gross ledger (`ties: true`, `violations: []`). Matched card settlements and invoice payments are excluded from candidacy; the underlying purchase/income keeps its treatment.
5. **Freeze the handoff.** Preview and export read the same snapshot ID; edits create new live versions; snapshots are byte-reproducible (content-addressed).

## 4. MCP contract

### 4a. Shipped today

- Tax-close (flag `MCP_TAX_CLOSE_ENABLED`): reads `get_close_status`, `preview_allocation`, `preview_tax_close`, `export_tax_close`, `list_close_transactions`, `get_statement_period_detail`, `propose_close_movements`; writes `apply_allocation`, `freeze_tax_close`, `apply_movement_match` (`finance:write`, expected revision, idempotency key).
- Studio (flag `MCP_STUDIO_READS_ENABLED`) and obligations (flag `MCP_OBLIGATIONS_READS_ENABLED`): the read tools listed in §1. These are consumed, not extended, by the tax close.

### 4b. New tools (dependency order)

| # | Tool | Kind | HITL gate |
|---|---|---|---|
| N0 | Regime validation on `create_tax_close({regime, basis})`, `preview_allocation`, `apply_allocation` | write/read | Cross-regime treatment → rejected. Selecting `basis` is human-only (PRD R0). |
| N1 | `preview_coverage_audit` | read | None — R1 worklist for accounts **and** freelance scope (jobs/invoices in vs. out). |
| N2 | `preview_bulk_allocation` + `apply_bulk_allocation` | preview → write | **Assisted.** Batch preview with per-treatment totals, unit impact, examples, exceptions. One idempotency key per batch; kicked rows stay `unresolved` atomically. Works for both regimes' treatment sets. |
| N3 | `ingest_statement_period` + `reconcile_statement_period` | write | **Assisted.** Human confirms timing items/waivers before `reconciled`. |
| N4 | `propose_invoice_matches` + `apply_invoice_match` | preview → write | **Assisted.** Exact matches may auto-propose; partials and unmatched invoices are human decisions. Recognition follows `basis`; never double-books income. |
| N5 | `get_receipt` / `get_invoice` / `get_bill` (detail + file/OCR) + `link_evidence` | read/write | Owner-scoped; OCR is data, never an auto-treatment. |
| N6 | Final `freeze_tax_close` (non-draft) | write | **Human-only signature.** Refuses when unresolved > 0, any period `unverified` without waiver, (rental) deposit balances unexplained, or (freelance) any invoice unaddressed (not matched, aged, or waived). |

## 5. Human-in-the-loop design (PRD §5, enforced in code)

- **Preview-before-write, always.** Every write has a paired preview returning the full impact (buckets, unit totals, deposit/receivable balances, exceptions) and a revision the write must present.
- **Batch approval, item exception.** Bulk preview groups rows by proposed treatment with examples and confidence; kicked rows revert to `unresolved` in the same atomic commit.
- **Exception queues are first-class and per-regime:** unresolved allocations, unmatched movements (rental), unmatched statement lines (both), unmatched invoices + unsupported expenses (freelance). All are included verbatim in the frozen snapshot.
- **Audit trail.** Approver, timestamp, preview revision, batch ID, evidence refs, tax-map version — stored per allocation set and pinned in the snapshot.
- **Scope hygiene.** Write tools appear only with `finance:write`; denials return an actionable scope hint; evidence redacts foreign rows; Studio cost/margin fields never leave the server.

## 6. Rollout

| Phase | Work | Exit criterion |
|---|---|---|
| **A** | N0 regime/basis fields + registry + validation (no rental behavior change); N1 coverage audit; R4 worklists | Cross-regime allocation is impossible; every PRD §1 gap has a count and owner |
| **B** | N2 bulk apply (both treatment sets) | Unresolved → $0 via approved batches |
| **C** | N3 statement verify; N4 invoice matching | Rental periods `reconciled`/waived; freelance invoices matched or aged |
| **D** | N5 evidence detail/link; `TimeInvoiceLink` + unbilled queue; rent-roll tie-out | Threshold items linked; unbilled computable |
| **E** | N6 final freeze gates per regime + memo | One frozen package per unit + roll-up per regime; preview = download |

App UI screens (reconciliation, splits, invoice matching) are a parallel track calling the same service; the MCP ships first because the agent is the current user.

## 7. Testing and release gates

Every gates list below must pass before *any* regime can freeze; freelance additionally requires gates 10–12:

1. **Offsetting missing entries** still fail reconciliation.
2. **Mixed rent/deposit receipt** stays open until evidence supports the split; rent + deposit balance move together.
3. **Card purchase + settlement:** exactly one deduction; remainders visible.
4. **Concurrent split edits:** second writer gets a revision conflict; books unchanged.
5. **Download after later edit:** snapshot export byte-identical to preview (hash match).
6. **Bulk batch atomicity + idempotent replay.**
7. **Two-tenant isolation;** catalog omits write tools without `finance:write`.
8. **Gross-totals parity** (`summarize` = export preview = bridge) with every treatment difference line-traceable.
9. **Search safety** (`%`/`_`/`\` literal handling) stays green.
10. **Cross-regime contamination:** Schedule E treatment in a Schedule C close (and reverse) is rejected; Schedule E category group never resolves in a Schedule C preview.
11. **Invoice double-count:** a matched invoice payment books income exactly once per `basis`; cash and accrual fixtures differ only in timing, and both reconcile to the same cash.
12. **Domain-total separation:** no test can sum bank + invoice + Studio amounts into one figure; payment links are the only bridge.

## 8. Security and privacy

- All reads/writes owner-scoped; no caller-supplied `userId`; no raw SQL/HTTP proxy; no bank credentials, tokens, or PII beyond tenant/client refs in list shapes.
- Snapshot downloads authenticated by snapshot ID; evidence retrieval owner-scoped with foreign-row redaction.
- Production DDL additive only; confirm before schema changes. The exposed Neon credential noted in the handoff docs must be rotated before the next sensitive change.
