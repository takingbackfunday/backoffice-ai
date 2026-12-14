# PRD: Schedule E Workpapers, Phase 3 Property Accounting & MCP Hardening

> **Implementation status (shipped):** R0–R3 were implemented and deployed 2026-12-13 (commits `7537b39`…`73138f9`; these proposal specs committed in `01ebb20`). The one requirement left open at ship time — the ES-R4 servicer-balance anchor comparison (Workstream 4) — has since been implemented (`EscrowBalanceAnchor` model, anchor-date comparison in `src/lib/debts/escrow.ts`, `ESCROW_ANCHOR_MISMATCH` balance-sheet/readiness warning, attended anchors API + panel, MCP `get_escrow_rollforward` anchor fields; core `4ba1e89`, wiring `8a2f434`). Prod DDL for `EscrowBalanceAnchor` was applied 2026-12-13 via the Neon prepare/complete flow (purely additive; regenerated with `prisma migrate diff` from the `01ebb20` schema), `docs/sql/period-lock-guard.sql` was reapplied (20 guarded tables, including the anchor), and the full stack was deployed in `cf2dcf0` (CI + Fly Deploy `completed/success`; `/api/health` ok). No part of this PRD remains unimplemented.

**Status:** Implemented · **Date:** 2026-12-12 · **Scope:** Addresses Priority Investments #2 (Schedule E Lines 3–20 + Shared-Overhead Proration), #4 (Fixed Assets/MACRS Depreciation, PITI Escrow Splits, Mileage Log), and #5 (MCP `list_accounts` / Date Serialization Hardening) · **Users:** Small property management & rental portfolio owners (1–20 properties; primary pilot: GMAS Properties — 15 properties, 26 accounts, ~1,100 txns/yr), plus their CPA and lender as downstream consumers · **Assistant:** AI agent via Backoffice MCP (read/preview/propose/owner-stated; human-only for postings, elections, policies, and approvals) · **Companion:** [SDD](./sdd-schedule-e-phase3-and-mcp-hardening.md) · **Builds on:** [Accounting Depth & Close Velocity PRD](./prd-accounting-depth-and-close-velocity.md) (Phases 1–2 shipped; this PRD/SDD delivers its Phase 3 property-accounting items — statement of cash flows excluded), [Interim Financial Statements PRD](./prd-interim-financial-statements.md), [Tax-Year Close Proposal](../proposals/prd-rental-tax-close.md).

Requirement IDs (`SE-R*`, `FA-R*`, `ES-R*`, `ML-R*`, `MCP-R*`) are local to this PRD.

---

## 1. Problem & Competitive Context

A 2026 capability evaluation of Backoffice against the three small-landlord accounting stalwarts (**Baselane**, **Stessa**, and **REI Hub**) — validated against live 2025 portfolio data via MCP — surfaced a sharp split:

* **Where Backoffice already leads the category:** Audit-grade rental tax-close rigor (disjoint bank-to-tax bridge, immutable SHA-256 frozen workpapers, period locks with drift detection, 13 domain-specific rental tax warnings, owner-attestation vs. bank-reconciliation separation, SBA-ready lender statements with NOI/EBITDA/DSCR, and prepare-and-approve MCP workflows).
* **Where Backoffice loses practical CPA and landlord usability today:**
  1. **No IRS Form 1040 Schedule E (Lines 3–20) per-property workpaper or shared-overhead proration.** `buildTaxCloseReport()` currently emits only aggregate `rentIncomeCents`, `expenseCents`, and `refundableDepositCents` per property, plus an unallocated `Shared overhead` sheet. Baselane (free Core), Stessa (Manage+), and REI Hub (all plans) all produce per-property Schedule E line-item summaries; REI Hub also supports portfolio overhead proration.
  2. **Missing Phase 3 property accounting depth:**
     * **Fixed assets & depreciation:** Fixed assets and accumulated depreciation exist only as manual point-in-time `BalanceItem` rows. Unlike REI Hub (fixed-asset schedule + annual depreciation) and Baselane Smart, Backoffice cannot split land vs. building basis, compute recommended MACRS schedules, promote capitalized repairs (currently flagged by `CAPITAL_CANDIDATE` ≥ $2,500) without manual rework, or export a Form 4562 workpaper.
     * **Escrowed mortgages (PITI):** Phase 2 shipped statement-driven Principal/Interest splits with Form 1098 true-up (`src/lib/debts/payment-splits.ts`), but landlords with escrowed mortgages (Principal + Interest + Tax/Insurance Escrow) cannot split escrow automatically or track non-cash tax/insurance disbursements out of escrow (unlike REI Hub's PITI templates).
     * **Mileage tracking:** Seeded categories include `"Mileage (standard rate)"` and `tax-warnings/registry.ts` already warns against booking cash rows there or mixing standard mileage with actual vehicle expenses — yet there is no trip log to actually record miles and feed Schedule E Line 6.
  3. **Live MCP contract defect:** Calling `list_accounts` on any account that has ever completed an import fails strict MCP `outputSchema` validation (`lastImportAt: expected string, received Date`). The identical unserialized `accountSelect` return path affects `update_account` and `create_account`, breaking agent-driven account discovery on real production datasets.

---

## 2. Goals & Non-Goals

### Goals
1. **Immediate MCP reliability (Workstream 1):** Fix `lastImportAt` Date serialization on account MCP tools and enforce a blanket regression guard across all MCP tools returning timestamps/dates.
2. **CPA-ready Schedule E handoff (Workstream 2):** Produce a per-property **IRS Schedule E Part I (Lines 3–21)** workpaper — including itemized **Line 19 ("Other")** details and optional, owner-saved **shared-overhead proration** — inside Tax Close preview, frozen snapshots, and XLSX exports, without breaking the disjoint bank-to-tax bridge or existing `2025.1` snapshots.
3. **Complete Phase 3 property accounting (Workstreams 3–5):**
   * **Fixed-Asset Register & MACRS Depreciation:** Per-property asset register, recommended MACRS schedules, attended repair-to-asset promotion, monthly depreciation posting, disposals, Balance Sheet single-source integration, and Form 4562 workpaper export.
   * **PITI Mortgage Escrow Support:** Extend `DebtPaymentRule` and `previewDebtPaymentSplits` to support 3-way Principal/Interest/Escrow splits, an `EscrowEntry` reserve ledger, and non-cash tax/insurance disbursements flowing to P&L, Schedule E, and Balance Sheet difference attribution.
   * **Mileage Log:** Per-trip mileage log with date-versioned IRS standard rates feeding Schedule E Line 6 (tax close only; excluded from book P&L/cash flow), wired into the existing `MIXED_MILEAGE_AND_ACTUAL_AUTO` guardrail.

### Non-Goals (Out of Scope for This PRD)
* Live bank feeds (Plaid/Yodlee/Finicity) or built-in banking/rent payment processing (tracked separately as Investment #1).
* Multi-user CPA login / read-only accountant portal / bundled receipt ZIP archive (tracked separately as Investment #3).
* IRS e-filing (Form 1040, Schedule E, Form 4562, 1099-NEC), filled IRS PDF overlays, or legal/tax advice. All outputs remain CPA handoff workpapers; the preparer's return governs.
* Full double-entry general ledger or accrual accounting (Backoffice remains cash / modified-cash basis with explicit non-cash items).
* Form 8825 (partnership/S-corp rentals), Schedule C tax close, or non-US tax regimes (UK SA105, DE Anlage V).
* Statement of Cash Flows (Track I / R9.1 in the sibling Phase 3 spec remains scoped under `FINANCIAL_STATEMENTS_ENABLED` and is not altered here, though all new non-cash items conform to `src/lib/financial-statements/non-cash.ts` so Cash Flow plugs in cleanly later).

---

## 3. Requirements

### Workstream 1 — MCP Serialization Hardening (`MCP-R`)

| ID | Pri | Requirement | Acceptance Criteria |
|---|---|---|---|
| **MCP-R1** | P0 | **Serialize `Account.lastImportAt` to ISO-8601 string.** `list_accounts`, `create_account`, and `update_account` must serialize `lastImportAt` (`Date \| null` → `string \| null`) via a shared `serializeAccount` helper before returning structured content. | Calling `list_accounts` and `update_account` against accounts with non-null `lastImportAt` succeeds and validates against `output-schemas.ts` (`timestamp.nullable()`). Live 2025 MCP account returns all 26 accounts cleanly. |
| **MCP-R2** | P0 | **All-tool timestamp/date serialization contract test.** Audit every MCP tool whose `outputSchema` includes `timestamp` or `day`, and add a Vitest suite feeding non-null `Date` values to every Prisma mock. | Zero tools pass raw `Date` instances across the MCP boundary. CI fails if a newly added MCP tool returns an unserialized `Date`. |

---

### Workstream 2 — Per-Property Schedule E (Lines 3–20) & Shared-Overhead Proration (`SE-R`)

| ID | Pri | Requirement | Acceptance Criteria |
|---|---|---|---|
| **SE-R1** | P0 | **Deterministic Schedule E Part I line mapping (Lines 3–21).** Map every `STANDARD` property's allocated `rent_income` and `expense` lines (plus eligible non-cash tax-close adjustments) to canonical IRS Form 1040 Schedule E Part I lines: Line 3 (Rents received), Line 4 (Royalties), Line 5 (Advertising), Line 6 (Auto & travel), Line 7 (Cleaning & maintenance), Line 8 (Commissions), Line 9 (Insurance), Line 10 (Legal & other professional fees), Line 11 (Management fees), Line 12 (Mortgage interest paid to banks), Line 13 (Other interest), Line 14 (Repairs), Line 15 (Supplies), Line 16 (Taxes), Line 17 (Utilities), Line 18 (Depreciation expense or depletion), Line 19 (Other — itemized), Line 20 (Total expenses = Σ Lines 5–19), Line 21 (Candidate net rental income/(loss) = Line 3 + Line 4 − Line 20). | Every seeded `CategoryGroup` has an explicit default mapping; users may override a category's target Schedule E line (`scheduleELineOverride`, nullable). Any unmapped expense category defaults deterministically to **Line 19 (Other)** with its category name preserved so no allocated dollar is ever dropped or silently merged. |
| **SE-R2** | P0 | **Bank-to-tax bridge preservation & non-cash disclosure.** Cash-basis Schedule E lines must reconcile to the cent with `bridge.buckets.candidate`. Non-cash Schedule E adjustments — forfeited/applied security deposits (Line 3), mileage deductions (Line 6), escrow tax/insurance disbursements (Lines 9/16/19), and posted depreciation (Line 18) — appear in their respective Schedule E lines with a separate **Cash vs. Non-Cash breakdown** and explicit bridge reconciliation footnote. | `Σ(cash Line 3 + Line 4) === candidate.inflowCents` (plus any expense offsets handled by sign) and `Σ(cash Lines 5–19) === |candidateExpenseCents|`, verified by property test. Non-cash adjustments never contaminate `bridge.buckets`. |
| **SE-R3** | P0 | **Itemized Line 19 ("Other") sub-schedule.** Because IRS Schedule E Line 19 requires listing each "Other" expense description and amount, the preview, frozen snapshot, and XLSX workbook must include a per-property **Line 19 Detail** breakdown (e.g., HOA & condo fees, Tenant-related expenses, Bank & wire fees, Office expense, custom categories). | `Σ(Line 19 Detail per property) === Line 19 total` to the cent for every property. |
| **SE-R4** | P1 | **Optional owner-saved Shared-Overhead Proration policy.** Building on Phase 3 R10.3: by default, `SHARED_OVERHEAD` expenses remain unprorated on a separate `Shared overhead — preparer allocates` sheet. An owner may save a versioned `OverheadProrationPolicy` on a `TaxClose` choosing one method (`EQUAL`, `UNIT_COUNT`, `SQUARE_FOOTAGE`, `GROSS_RENT_SHARE`, `CUSTOM_WEIGHTS`), explicit target `STANDARD` properties (`PropertyType.LAND` excluded by default), and optional `timeWeighted` scaling by days owned in the tax year. | Saving a policy is **app-only (attended)**, bumps `revision`, and never mutates source transactions or allocations. Proration uses exact BigInt largest-remainder math per Schedule E line so `Σ(prorated shares) === overhead total` to the cent. When active, the **Schedule E** tab shows `Direct | Prorated Overhead | Combined` per property, and a dedicated **Proration Schedule** tab prints policy revision, weights, days owned, and per-line allocations. |
| **SE-R5** | P0 | **Snapshot versioning & byte-identical backwards compatibility.** Bump `TAX_MAP_VERSION` from `'2025.1'` to `'2026.1'` for newly frozen snapshots carrying `scheduleE` (and optional `prorationSchedule`). | Existing frozen `'2025.1'` snapshots continue to export **byte-identical** XLSX files (verified by golden snapshot test). Newly frozen `'2026.1'` snapshots render identically on re-download regardless of subsequent ledger edits. |
| **SE-R6** | P1 | **MCP & UI parity for Schedule E and proration.** Expose Schedule E lines inside `preview_tax_close` (and a dedicated `preview_schedule_e` read tool if payload size warrants) plus `preview_overhead_proration` (read-only) in MCP. Render an interactive per-property Schedule E table and Proration policy editor inside `/tax-close/[closeId]`. | Agents can preview Schedule E totals and simulate proration methods without writing; saving a proration policy remains app-only. All outputs carry the disclaimer: *"Candidate Schedule E workpaper — before Form 8582 / PAL limitations; preparer verifies."* |

---

### Workstream 3 — Fixed Asset Register & MACRS Depreciation Schedule (`FA-R`)

| ID | Pri | Requirement | Acceptance Criteria |
|---|---|---|---|
| **FA-R1** | P1 | **Per-property fixed asset register.** Track depreciable and non-depreciable assets (`FixedAsset`) per `STANDARD` property (or portfolio-level `SHARED_OVERHEAD` equipment/vehicles) across IRS MACRS classes: `LAND` (non-depreciable), `RESIDENTIAL_RENTAL_BUILDING` (27.5-yr SL, mid-month), `NONRESIDENTIAL_BUILDING` (39-yr SL, mid-month), `QUALIFIED_IMPROVEMENT_PROPERTY` (15-yr SL), `LAND_IMPROVEMENT` (15-yr 150DB), `RENTAL_PERSONAL_PROPERTY` (5-yr 200DB — appliances, carpet, furniture), `VEHICLE` (5-yr 200DB), `OFFICE_EQUIPMENT` (5-yr 200DB), `OFFICE_FURNITURE` (7-yr 200DB), and `OTHER`. Store placed-in-service date, cost basis, prior accumulated depreciation (as-of date), and explicit preparer bonus/§179 elections. | Land is tracked as its own `LAND` asset and **never** depreciates. Cost basis, bonus %, and §179 are owner/preparer-supplied — the app never silently elects bonus or §179. Period lock blocks creating/editing assets with `placedInServiceDate ≤ lockedThroughDate` unless explicitly unlocked. |
| **FA-R2** | P1 | **Pure MACRS GDS recommended schedule engine.** Compute annual & monthly recommended depreciation in integer cents using IRS Pub 946 GDS tables/rules (SL mid-month for 27.5/39-yr real property; 200DB/150DB switching to SL with half-year or mid-quarter convention for personal/land-improvement property). Detect the >40% Q4 non-real-property placed-in-service test and emit a `MID_QUARTER_REQUIRED` warning. | Cumulative depreciation never exceeds `costBasis − section179 − bonus`. Every schedule view and export prints: *"Recommended schedule — preparer's Form 4562 governs."* |
| **FA-R3** | P1 | **Attended repair-to-asset promotion.** From `/fixed-assets` or a `CAPITAL_CANDIDATE` (≥ $2,500) tax warning, an owner can promote one or more ledger lines (transactions or splits) into a new `FixedAsset`. | Promotion is **app-only (attended)**, creates `FixedAssetSource` links (unique `lineKey`; a line can fund at most one asset), and atomically reclassifies the source lines to a `CAPITAL_PURCHASE`-role category in the same DB transaction (respecting period locks and split CAS). Nothing is both expensed on Schedule E and capitalized on the Balance Sheet. |
| **FA-R4** | P1 | **Attended monthly depreciation posting & disposals.** Owners post monthly `DepreciationEntry` rows (`basis: RECOMMENDED \| PREPARER`, keyed by `(fixedAssetId, 'YYYY-MM')`) — supporting one-click annual spread via largest-remainder math from either recommended or preparer-supplied annual Form 4562 figures. Owners can record a disposal (`disposedDate`, `saleProceeds`), posting the final partial-period depreciation and recording the non-cash gain/loss. | Unique `(fixedAssetId, month)` prevents double-posting. Posted entries are subject to period lock. Disposal proceeds map to `StatementRole.ASSET_SALE_PROCEEDS` and remove cost + accumulated depreciation from the Balance Sheet while recording non-cash disposal gain/loss. |
| **FA-R5** | P1 | **Single-source rule with legacy `BalanceItem` + Statements & Schedule E wiring.** For any property, fixed assets come either from `FixedAsset` + `DepreciationEntry` **or** from legacy `BalanceItem` (`FIXED_ASSET_COST` / `IMPROVEMENTS` / `ACCUMULATED_DEPRECIATION`) — never both. Provide an attended `convertLegacyItems(workspaceId)` flow splitting legacy cost into `LAND` + building assets and verifying NBV agreement at conversion date. | Posted depreciation feeds **Schedule E Line 18** (Tax Close) and **P&L / Balance Sheet** (Financial Statements, when `includeDepreciation` is enabled) from the exact same `DepreciationEntry` rows, preserving exact Balance Sheet equity attribution (`Σ attribution === Δ`). |
| **FA-R6** | P1 | **Form 4562 workpaper export & MCP tools.** Add a `Fixed Assets (4562 Workpaper)` tab to the Tax Close XLSX (when assets exist) and standalone CSV export. Expose `list_fixed_assets`, `preview_depreciation_schedule`, and `create_fixed_asset` (owner-stated onboarding from prior Form 4562 only; `provenance: OWNER_STATED`) over MCP. | Promotion, posting depreciation, disposals, and legacy conversion remain strictly **app-only**. |

---

### Workstream 4 — PITI Mortgage Escrow Support in Debt Splits (`ES-R`)

| ID | Pri | Requirement | Acceptance Criteria |
|---|---|---|---|
| **ES-R1** | P1 | **Escrow configuration on `DebtPaymentRule`.** Extend `DebtPaymentRule` with optional `escrowMode` (`NONE` default, `FIXED_MONTHLY`, `PER_PAYMENT_OVERRIDE`), `scheduledEscrow`, and `escrowCategoryId` (category carrying new `StatementRole.ESCROW`). | Existing non-escrowed rules (`escrowMode = NONE`) behave identically with zero breaking changes. |
| **ES-R2** | P1 | **3-way Principal / Interest / Escrow split engine.** Extend `previewDebtPaymentSplits()` so escrowed mortgage payments split into up to 3 lines (`PRINCIPAL`, `INTEREST`, `ESCROW`). For anchored windows, escrow contributions `Σ E_k` are carved out of total payments `S` first so `S_pi = S − Σ E_k`, principal remains strictly lender-anchor-derived `P = B(a₁) − B(a₂)`, and interest `I = S_pi − P` scales across declining-balance weights and reconciles to Form 1098 Box 1 on December's payment. | `P_k + I_k + E_k === |payment_k|` to the cent for every payment. When a payment amount changes mid-year (common after annual escrow analysis), flag `ESCROW_OR_PAYMENT_CHANGE` rather than silently assigning the delta to extra principal. Applying a `DebtSplitBatch` atomically writes `TransactionSplit` lines AND linked `EscrowEntry` (`CONTRIBUTION`) rows with a cascading FK (`onDelete: Cascade`) to `TransactionSplit.id`. |
| **ES-R3** | P1 | **Escrow reserve ledger & non-cash disbursements.** Track per-debt `EscrowEntry` events (`OPENING_BALANCE`, `INITIAL_FUNDING`, `CONTRIBUTION`, `TAX_DISBURSEMENT`, `INSURANCE_DISBURSEMENT`, `PMI_DISBURSEMENT`, `HOA_DISBURSEMENT`, `OTHER_DISBURSEMENT`, `REFUND`, `ADJUSTMENT`), with roll-forward `Opening + Initial + Contributions − Disbursements − Refunds ± Adjustments = Closing`. Owners enter annual servicer escrow statement disbursements (property tax, hazard insurance, PMI/HOA) as attended events (or owner-stated MCP entry with statement evidence). | Escrow **contributions** never hit P&L or Schedule E; they build the **Escrow Reserve** current asset on the Balance Sheet. Escrow **disbursements** reduce the Escrow Reserve asset and register as **non-cash expenses** in `non-cash.ts`, flowing to P&L and Schedule E (Line 16 Taxes, Line 9 Insurance, Line 19 Other) in the year disbursed by the servicer. |
| **ES-R4** | P1 | **Balance Sheet equity tie & escrow reconciliation.** Add `Escrow Reserves` to Balance Sheet assets and an 8th difference-attribution bucket (`escrow = ΔEscrowAsset + Σ ESCROW + Σ EscrowDisbursements`, where `ESCROW` outflows are negative and `EscrowDisbursements` is positive magnitude). Warn if closing escrow balance goes negative or differs from a dated servicer escrow balance anchor. | Exact algebraic identity `Σ(all 8 attribution buckets) === Δ` holds in property tests for arbitrary combinations of contributions, disbursements, refunds, and period-crossing payments. |

---

### Workstream 5 — Mileage Log (`ML-R`)

| ID | Pri | Requirement | Acceptance Criteria |
|---|---|---|---|
| **ML-R1** | P1 | **Trip logging & substantiation fields.** Record `MileageTrip` entries with date, `workspaceId` (`STANDARD` property or `SHARED_OVERHEAD`), origin, destination, business purpose, one-way miles (`Decimal(8,2)`), `roundTrip` boolean, required `vehicleLabel`, `recordedAs` (`CONTEMPORANEOUS \| RECONSTRUCTED`), `provenance` (`APP \| OWNER_STATED`), and notes. | Trips entered > 7 days after trip date or via MCP automatically record `recordedAs = RECONSTRUCTED`. Period lock blocks creating/editing/deleting trips with `date ≤ lockedThroughDate`. |
| **ML-R2** | P1 | **Date-versioned IRS standard mileage rate engine.** Pure rate lookup in tenths of a cent by trip date (`2024: 67.0¢`, `2025: 70.0¢`, `2026-01-01..2026-06-30: 72.5¢`, `2026-07-01..2026-12-31: 76.0¢`). Fail closed (reject calculation with actionable error) for any trip date without a published IRS rate. | Exact integer calculation per rate period: `roundHalfUp(Σ milesHundredths × (roundTrip ? 2 : 1) × rateTenthCents / 1000)` cents. Mid-year 2026 rate split (`2026-06-30` vs. `2026-07-01`) verified by unit test. |
| **ML-R3** | P1 | **Tax Close Schedule E Line 6 integration (never book P&L).** Logged mileage deductions appear **only** in Tax Close as non-cash **Schedule E Line 6 (Auto & travel)** adjustments per property (and eligible for overhead proration when assigned to `SHARED_OVERHEAD`), plus a `Mileage Log` tab in the Tax Close XLSX showing both trip date and entry timestamp (`createdAt`). | Mileage never enters Financial Statements P&L, cash totals, or bank-to-tax cash bridge. |
| **ML-R4** | P1 | **Guardrail integration.** Wire `MileageTrip` into the existing `MIXED_MILEAGE_AND_ACTUAL_AUTO` rule in `src/lib/tax-warnings/registry.ts` so logging mileage trips on a `vehicleLabel` in a year with actual auto expenses (insurance, fuel, repairs, lease) triggers the warning immediately. | Warning names affected vehicle, mileage deduction, actual auto spend, and reminds owner/CPA that only one method per vehicle per year is allowed (parking/tolls excepted). |
| **ML-R5** | P1 | **UI & MCP parity.** Provide `/mileage` (linked from Tax Hub `/tax` and sidebar) for trip entry, vehicle summary, and CSV export. Expose `list_mileage_trips`, `summarize_mileage`, and `create_mileage_trip` (sets `provenance: OWNER_STATED`, `recordedAs: RECONSTRUCTED`) over MCP. | `page.capabilities.ts` sidecar passes `pnpm run build:capabilities --check`. |

---

## 4. Human-in-the-Loop Governance Matrix

All five workstreams obey Backoffice's established three-tier contract (with the `MCP_DIRECT_APPROVAL_ENABLED=1` amendment applying only to batch proposals, never to elections, postings, or policies):

| Tier | Operations in This PRD | Rule |
|---|---|---|
| **Automatic (deterministic)** | Account timestamp serialization, Schedule E line mapping, Line 19 itemization, proration math (preview), MACRS recommended schedule math, PITI split math (preview), IRS mileage rate lookup & totals, escrow roll-forward, guardrail evaluation, lock enforcement | Pure TypeScript, integer cents / BigInt, property-tested, zero silent writes |
| **Assisted / Owner-Stated (MCP allowed with provenance)** | `propose_debt_payment_splits` (PITI batch proposal), `create_fixed_asset` (prior Form 4562 onboarding only; `OWNER_STATED`), `create_mileage_trip` (`OWNER_STATED`, `RECONSTRUCTED`), `record_escrow_disbursement` (statement-referenced preview/entry if enabled, or app-only — see SDD §5) | Preview returns exact cents & exceptions; provenance recorded; never alters locked periods |
| **Human-only (app-only, attended)** | Saving/updating `OverheadProrationPolicy`, promoting ledger lines to `FixedAsset`, posting `DepreciationEntry`, recording `FixedAsset` disposals, converting legacy `BalanceItem`s, saving `DebtPaymentRule` escrow config, recording escrow adjustments, final tax-close approval | Cookie session + exact same-origin (`attendedRoute`); unreachable from MCP |

---

## 5. Rollout Phasing & Feature Flags

| Release | Workstreams | Flag | Exit Gate |
|---|---|---|---|
| **R0 (Hotfix)** | Workstream 1: MCP `lastImportAt` serialization fix + all-tool Date contract test | None (bugfix, always on) | Live MCP `list_accounts` & `update_account` succeed on 2025 dataset; contract test green in CI |
| **R1 (Tax Deliverable)** | Workstream 2: Schedule E Lines 3–21 workpaper + Line 19 detail + Shared-Overhead Proration | `TAX_CLOSE_ENABLED` (Schedule E auto-included in `taxMapVersion: '2026.1'`); `PROPERTY_ACCOUNTING_ENABLED` (proration policy save) | Golden test confirms `2025.1` snapshots byte-identical; 2025 GMAS replay produces exact Schedule E Lines 3–21 tying 100% to candidate bridge |
| **R2 (Property Depth)** | Workstreams 3 & 5: Fixed Assets / MACRS + Mileage Log | `PROPERTY_ACCOUNTING_ENABLED` | Property tests for MACRS/NBV/mid-quarter/mileage rate split; Postgres period-lock trigger tests; Schedule E Lines 6 & 18 tie end-to-end |
| **R3 (Mortgage Escrow)** | Workstream 4: PITI Escrow Splits & Reserve Ledger | `LEDGER_SPLITS_ENABLED` + `DEBT_ESCROW_ENABLED` | 3-way split sum invariant, Form 1098 true-up with escrow, cascading `sourceSplitId` delete test, 8-bucket Balance Sheet `Σ === Δ` property test |

---

## 6. Success Metrics

1. **MCP reliability:** `list_accounts` and 100% of registered MCP tools pass strict `outputSchema` validation on live 2025 data (0 Date-serialization errors).
2. **Schedule E parity:** On a finalized rental close, a CPA can copy **IRS Form 1040 Schedule E Lines 3–21** and **Line 19 itemization** per property directly from the `Schedule E` and `Line 19 Detail` tabs without pivoting raw transactions — with 100% cent-for-cent traceability back to the `Bridge` tab.
3. **Proration accuracy:** Turning on a proration policy distributes 100% of `SHARED_OVERHEAD` cents across `STANDARD` properties with zero rounding drift and zero mutation of source ledger rows.
4. **Property accounting completeness:** Landlords can promote ≥ $2,500 repairs to depreciable assets, post annual/monthly Form 4562 depreciation, log mileage across mid-year IRS rate changes, and split PITI escrowed mortgages — all with exact Balance Sheet equity attribution (`Δ = 0` on clean books) and full period-lock protection.
