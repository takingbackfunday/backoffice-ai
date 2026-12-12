# PRD: Tax-Year Close — Multi-Regime Proposal (Rental + Freelance)

> **Proposal status (unbuilt):** The **Schedule C / freelance tax-close regime** and pluggable regime registry described here are **not implemented** (`0` references in `src/`). The rental (`SCHEDULE_E`) tax-close core shipped separately and is documented in [`docs/finance-mcp.md`](../finance-mcp.md) and [`docs/tax-close-final-approval.md`](../tax-close-final-approval.md).

**Status:** Proposed (unbuilt for Schedule C) · **Users:** Rental owner, freelancer (Studio/Client), and their tax preparer · **Assistant:** AI agent via Backoffice MCP (proposer only, never decision-maker) · **Companion:** [SDD](./sdd-rental-tax-close.md)

## 1. Problem

Backoffice serves two taxpayer shapes — **rental owners** (`PROPERTY` projects, Schedule E) and **freelancers** (`CLIENT` projects, Studio: jobs/time/quotes/invoices, Schedule C). Their tax questions differ, but the handoff *shape* is identical: *Are the books complete? Do they agree to source records? Whose income or expense is this? What supports it?*

Today only half of that exists, and only for rental:

**Rental (live, verified 2026-11-29, read-only):** 1,101 transactions across 26 USD accounts (inflow $253,397.26 / outflow $330,571.37); all categorized (113 categories, 21 Schedule-E groups). Yet 312/312 statement periods are `unverified`, only 5/1,101 transactions are tax-allocated (1,096 unresolved, ~$246k in / ~$331k out), 722/1,101 rows sit in catch-all `Business`, transfers (277 proposed matches) are unpersisted, 0 receipts/invoices/bills exist for 2025, and 0 snapshots are frozen.

**Freelance (Studio foundation shipped, tax integration absent):** `Job`, `TimeEntry`, `Quote`, `Invoice`, `ClientProfile` models and read-only MCP tools (`list_jobs`, `get_job`, `list_time_entries`, `list_quotes`, `get_quote` behind `MCP_STUDIO_READS_ENABLED`; `list_invoices`, `list_bills`, `list_work_orders`, `list_receipts` behind `MCP_OBLIGATIONS_READS_ENABLED`) all exist with strict ownership and cost/margin redaction. But there is no Schedule C tax map, no invoice↔bank matching, no receivables view, and no way to compute unbilled work (time entries have no invoice link in the schema). **Crucially, Studio amounts are deliberately not added to bank activity** — cash and accrual records stay separate, so a freelancer's handoff cannot be a simple ledger export.

**Goal:** one tax-close engine with **pluggable regimes** — `SCHEDULE_E` (rental) and `SCHEDULE_C` (freelance) — producing a dated, frozen, per-unit workpaper package (per property *or* per client/project) where every reported dollar traces to a source record, its treatment, and supporting evidence.

## 2. Extensibility principle (this revision)

**Build the engine once; add tax regimes as data + rules, never as new engines.**

| Layer | Regime-agnostic (build once) | Regime-specific (plugged in) |
|---|---|---|
| Close scope | `TaxClose`: tax year, accounts, owner, period | Regimes differ in attribution unit (property vs. client/project) |
| Source records | Immutable bank/ledger rows; integer cents | Rental: statements + rent roll. Freelance: statements + invoices + time/quotes |
| Allocation | Versioned set, sums-to-source, revision-guarded, idempotent | Treatment set, tax map, basis (cash/accrual), deposit vs. receivables buckets |
| Bridge | Disjoint buckets; gross = candidate + excluded + unresolved; `ties` check | Buckets named per regime; schedule line mapping versioned |
| Freeze/export | Content-hashed snapshot; preview = download | Regime-specific cover memo and tabs |

Rules that make this robust:

1. **A close has exactly one regime for its whole life.** No row may be allocated under a regime other than its close's. Cross-regime contamination is a hard error, not a warning.
2. **Tax maps are versioned data, not code constants.** Category groups carry `regime + scheduleRef + taxType`; a snapshot records the map version it used, so a re-performer gets the same numbers.
3. **Basis is explicit per close** (cash vs. accrual for Schedule C). The engine never assumes it.
4. **Domain totals never merge.** Bank activity, invoice balances, and Studio time/quotes are three measures that reconcile *to each other* through links — they are never summed into one number. (This is already an invariant in the Studio and obligations SDDs; the tax close inherits it.)
5. **New regimes must pass the same release gates** (§8 of the SDD) before any user can freeze under them.

## 3. Target acceptance metrics

Per regime, the handoff is done when **all** hold:

1. **Population:** every in-scope account × month is populated or formally waived; coverage report shows first/last observed date per account.
2. **Reconciliation:** 312/312 periods `reconciled` (balances **and** entries tie, timing items documented) or waived. Freelance additionally: every invoice is matched to payment(s) or listed as open A/R.
3. **Classification:** 100% of in-scope rows allocated; unresolved bucket = $0.00; splits sum to source to the cent; basis stated on the close.
4. **Attribution:** per-unit totals (Schedule E per property; Schedule C per client/project roll-up); zero catch-all rows without a documented reason; `filingOwner` set on every line.
5. **Transfers & double-count guards:** internal transfers and card settlements excluded exactly once; invoice payments never double-counted with bank receipts; original purchase keeps its treatment.
6. **Evidence:** threshold expenses linked to documents (or flagged "unsupported — preparer judgment"); rental income ties to rent roll; freelance income ties to invoices/contracts (and 1099s received); mileage/home-office flagged as preparer-owned.
7. **Artifact:** frozen snapshot with content hash; preview = download to the cent after later edits; cover memo lists scope, regime, basis, totals, open items, and assumptions.
8. **Audit:** every human approval records who, what preview revision, and what evidence was shown.

## 4. Users and roles

- **Rental owner / freelancer** — owns the books, approves every treatment, signs the freeze.
- **Tax preparer** — consumes the frozen package; traces any total to source rows; makes judgment calls (capitalization, depreciation, home office, mileage method) the system flags but never makes.
- **AI agent (MCP client)** — may read, preview, and propose. It may not apply treatments, reconcile, match invoices, or freeze without a recorded human approval.

## 5. Core principle: human-in-the-loop (non-negotiable)

Tax is attestation. Automation maximizes *how fast a human can correctly decide*, never *how few decisions a human makes*.

| Tier | Examples | Rule |
|---|---|---|
| **Full auto (deterministic)** | Bridge tie-outs; exact transfer matches (both legs/amounts/dates agree to the cent); sum validation; invoice↔payment exact matches | Auto, combined with logged, reversible |
| **Assisted (propose → approve)** | Categorization by description/payee; bulk allocation batches; property/client attribution from history; partial payment matches | Preview with examples, evidence, and dollar impact; human approves per batch or kicks rows to an exception queue. No silent bulk-apply. |
| **Human-only** | Repair vs. capitalization; personal vs. rental/business use; deposit vs. income; depreciation/elections; mileage & home-office; waiving a missing statement; freezing/exporting | System surfaces a worklist with context. Never decides. |

Mandatory mechanics (already shipped for rental; extended to every regime and tool): previews write nothing; `apply_*` requires `finance:write`, an expected revision, and an idempotency key; stale revisions conflict without writing; unresolved stays visible and excluded; freeze defaults to draft when unresolved items remain. **Freeze is a signature** — it requires explicit human confirmation showing unresolved count, reconciliation status, and regime/basis.

## 6. MECE requirements

Each requirement answers one preparer question; together they cover the handoff. Every requirement applies per regime.

### R0 — Regime and tax map ("Which rules govern this close?")
- **P0 (new).** `TaxClose` carries `regime: SCHEDULE_E | SCHEDULE_C` and `basis: CASH | ACCRUAL` (Schedule C). Category groups are dual-tagged by regime; treatments are validated against the close's regime. A versioned tax-map document registers schedule lines per regime.
- **Acceptance:** closing a Schedule E row under a Schedule C close (or vice versa) is rejected; snapshot records `regime`, `basis`, and tax-map version.
- **Foundation:** the Studio/Client records and reads listed in §1 already exist; R0 is purely the close-side binding.

### R1 — Population completeness ("Is everything in the ledger?")
- **P0.** Coverage audit per account × month (first/last observed, row count, import provenance); zero-activity vs. missing-import determination; dedupe check. Freelance additionally: every active job/contract appears in the close scope or is waived; every invoice in period is in or out with a reason.
- **Acceptance:** coverage report with zero unexplained gaps; import provenance populated.

### R2 — Source reconciliation ("Do the books agree to source records?")
- **P1 (new tool).** Rental: statement ingestion (balances + lines + timing items) and verify write. Freelance: invoice↔payment matching (propose exact/partial matches, human confirms) and A/R aging; bank statements reconcile the same way as rental.
- **Acceptance:** missing statement stays `unverified` even in a zero-activity month; `reconciled` requires balances **and** entry-level matching (netting alone is insufficient — an omitted debit and credit can cancel); later imports flip reconciled periods to `needs_review`.

### R3 — Booking classification ("What is each dollar?" — treatment only)
- **P0 (new tool).** Bulk apply: category→treatment mapping plus batch `apply_allocation` with batch preview. Rental treatments: `rent_income / refundable_deposit / expense / excluded / unresolved`. Freelance treatments: `service_income / expense / excluded / unresolved` (plus accrual variants: `receivable` / `deferred` buckets per basis).
- **Acceptance:** splits sum to source to the cent; unknown remainders are explicit `unresolved` lines; moving rent out of a deposit updates rent report and deposit balance atomically (rental); invoice payments never create income twice (freelance). No split inferred from memo text alone.

### R4 — Attribution ("Which unit and which filer?")
- **P0.** Rental: re-attribute `Business`/`Personal` rows to real properties; per-property closes. Freelance: attribute income/expenses to client/project; shared overhead flagged for preparer allocation (never auto-spread). A project identifies an activity; it does not by itself establish legal ownership — the owner confirms; `filingOwner` is set per line.
- **Acceptance:** per-unit totals; no catch-all rows without a documented reason.

### R5 — Transfer & duplication elimination ("What is counted exactly once?")
- **P1.** Rental: persist the 277 proposed transfer/card-settlement matches; resolve the 547 unmatched. Freelance: link invoice payments to bank receipts so income is recognized once (basis-dependent); card settlements excluded like rental.
- **Acceptance:** bridge shows exclusions; remainders visible; gross-to-candidate tie-out holds.

### R6 — Substantiation ("Can you prove it?")
- **P2 (new tools).** Evidence retrieval (file/OCR content, not boolean-only) and transaction↔evidence linking. Rental: rent roll/leases. Freelance: contracts, 1099-NECs received, mileage logs, home-office inputs. OCR text is data, never an auto-treatment.
- **Acceptance:** threshold items linked; unsupported flagged for preparer judgment.

### R7 — Non-cash adjustments ("What is not a bank transaction?")
- **P2 (preparer-owned).** Rental: depreciation, capitalization, mortgage-interest allocation, Section 179, estimates, carryovers. Freelance: depreciation, home-office calc, mileage method, estimated payments, self-employment tax worksheet. The system flags; the preparer decides.
- **Acceptance:** adjustments schedule per unit tying to candidate lines; missing schedules flagged in the memo.

### R8 — Freeze, export, and memo ("What does the preparer receive?")
- **P1 (existing + new).** Freeze + export by snapshot ID + 1-page memo (scope, regime, basis, per-unit totals, bridge, reconciliation status, open items, assumptions, hash). Gated: final freeze refuses when unresolved > 0, any period is `unverified` without a waiver, or (freelance) any invoice is unaddressed.
- **Acceptance:** preview = download to the cent after later edits; drafts labeled; snapshots byte-reproducible.

## 7. Non-goals

- Depreciation computation, household estimates, return preparation, e-filing — left to tax software/preparer.
- Regimes beyond these two (Schedule D, partnerships, S-Corp) — addable later through the same regime registry, explicitly out of this build.
- Live bank connections, invoice sending/payment initiation, signatures — attended app flows, never MCP tools.

## 8. Delivery plan

| Phase | Ships | Unlocks |
|---|---|---|
| **A (now, existing tools)** | R0 regime field + tax-map registry (schema, no behavior change for rental); R1 coverage audit; R4 worklists | Every gap has a count; new regimes can't contaminate rental |
| **B (new bulk tool)** | R3 bulk apply (both regimes) with batch preview + exception queue | Unresolved → $0 in hours |
| **C (new ingest/match tools)** | R2 statement verify + invoice↔payment matching | "Complete and verified" becomes provable in both regimes |
| **D (new evidence tools)** | R6 retrieval + linking; rent roll; freelance contracts/1099s/mileage flags | Substantiation tier |
| **E (close-out)** | R8 freeze gates per regime + memo, per-unit packages | Complete handoff for both Schedule E and Schedule C |

## 9. Risks

- **Cross-regime contamination** (Schedule E category landing in a Schedule C close) — mitigated by R0 hard validation + §8 SDD gates.
- **Cash/accrual confusion** for freelancers — mitigated by explicit `basis` on the close and income-recognition buckets.
- **Auto-classification overreach** — mitigated by §5 tiers and mandatory batch previews.
- **Recomputed exports drift** — mitigated by R8: only frozen snapshots are handed off.
- **Scope creep into filing** — mitigated by §7; the memo states what the package does not do.

## 10. Pilot tests (replay 2025, both regimes)

**Rental:** all 26 accounts have explicit period statuses; the mixed $2,940 rent-and-deposit receipt stays open until evidence supports the split; card-payment rows remain traceable without generating rent or expense; the preparer traces one property total to source rows without a spreadsheet.
**Freelance (new seeded fixture):** every invoice is matched or aged; a partial payment leaves a visible remainder; bank receipts never double-count income; unbilled time (once the time→invoice link exists) surfaces as an explicit queue; gross totals match the ledger to the cent with every treatment difference traceable to specific lines.
