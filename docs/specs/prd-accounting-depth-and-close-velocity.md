# PRD: Accounting Depth, Close Velocity & Compliance Suite

**Status:** Phase 1 shipped (2026-12-05; flags enabled, pilot ceremony skipped — see [verification and rollout](../archive/accounting-depth-phase-one-verification.md)); Phase 2 shipped except email-in D2 (`INBOUND_RECEIPTS_ENABLED` off); **Phase 3 (Tracks I–J: cash flow statement, fixed assets, mileage, proration) is unbuilt / proposed** · rev. 2, 2026-12-04 · **Users:** Rental owner & solo business owner (single-owner primary persona: GMAS Properties — 15 properties, 26 USD accounts, ~1,100 txns/yr), plus their lender and tax preparer as downstream consumers · **Assistant:** AI agent via Backoffice MCP (reads, previews and proposes; never approves a batch, signs, unlocks, or files) · **Companion:** [SDD](./sdd-accounting-depth-and-close-velocity.md) · **Siblings:** [Tax-Year Close Proposal](../proposals/prd-rental-tax-close.md) (cited as TC-), [Interim Financial Statements PRD](./prd-interim-financial-statements.md) (cited as FS-)

Requirement IDs (R1.1 …) are local to this PRD. Sibling requirements are cited with their prefix, e.g. FS-R8 or TC-R4.

> **Current focus (2026-12-09, owner correction — supersedes the data-entry sequencing in §5/§8 for the immediate work; requirements and acceptance criteria are unchanged): the goal right now is development, not adding the owner's real data.**
>
> - The owner (Dad) will supply the 2026 records and documents in about a week. Until that material arrives, importing real 2026 transactions into production, linking payees to vendors, collecting W-9/TIN details and entering debt statement balances are **not** the next tasks.
> - The immediate goal is to have the **container ready** for whatever arrives, in whatever shape it arrives: every intake path the material will use (bank CSV/Excel/PDF import, debt statements → anchors or fixed splits, vendor/W-9 details → 1099 classification and status worklists) must be proven on synthetic and edge-case fixtures, preview-first, with anything ambiguous or unmatched landing in a visible worklist — never guessed or written silently.
> - When the material arrives, work proceeds in stages: **staged intake → preview → owner review → apply → H5 review**. Real-data H5 sign-off and relying on the 1099 report remain post-arrival gates. The 2027-01-15 / 2027-02-01 dates remain hard downstream gates, not a reason to enter unreviewed data early.
> - Unchanged safety gates: rotate the Neon credential **before** the first real TIN is stored; TIN entry stays app-only (last-4 display; MCP sees status only); no prod DDL, push, deploy or flag change without explicit owner approval. Track D (direct bills + email-in) was **pulled into container scope by owner decision 2026-12-09** (supersedes the 2026-12-08 deferral); its prod schema steps and flag enablement still need their own per-step approvals.

---

## 1. Problem

Backoffice combines single-owner property operations, bookkeeping, and freelance studio tools with an MCP interface and explicit workpaper guardrails (no invented balances, no plugged equity, content-hashed snapshots).

Running the real 2025 books (`GMAS Properties`, verified read-only via MCP on 2026-12-04) shows where the workflow and the accounting model fall short:

| Observation in the 2025 books | Root gap |
|---|---|
| 722 of 1,101 rows (65.6%) sit in the catch-all `Business` project. 233 are transfers or card payments. Of the ~435 expense rows (~$69.7k), ~$45.4k is property-specific (property tax $25,873.69 in 11 per-property county payments, HOA, lawn care with property addresses in the memo, supplies), ~$10.6k is genuinely shared overhead (bank fees, software, phone, liability insurance, accounting) and ~$13.8k is vehicle/travel. `Business` and `Personal` are stored as property-type projects. | **No bulk attribution, and catch-alls pass as properties.** Re-assigning rows is one at a time, and tax-close final approval accepts any property-type project, so `Business` would pass as a Schedule E property. |
| 901 of 1,101 rows are unresolved in the 2025 tax close and none are allocated. (The 100 exact transfer/card-payment matches are already saved — 200 legs.) 0 of 113 categories have a `statementRole`; Step 3 already offers the 6 seed suggestions one click at a time. | **Close throughput:** allocation is one transaction at a time, and role suggestions don't show their side effects (e.g. lease payments booked as loan principal). |
| 13 security-deposit rows ($11,600 held, $4,160 returned) aren't linked to leases, and the tax close refuses final approval while any refundable-deposit line exists. Deposit-held rows include likely rent: "deposit and March rent" ($2,940), "rest of deposit & April" ($360), and a $4,040 receipt equal to 2× the property's $2,020 rent. | **No deposit lifecycle or substantiation**, so the 2025 close can't be finalized at all. |
| 50 fuel and rental-car charges ($2,191.34) booked to `Mileage (standard rate)` next to $6,213.61 of auto insurance. The 23 `Loan principal repayment` rows ($24,282.40) are 12 Nissan lease payments, a BofA vehicle loan (including two $1,000 extra payments) and one $9,577.88 branch withdrawal. 12 "Interest Earned" rows sit in `Rents received`. Two rent receipts are net of tenant-paid repairs ($1,600 = $1,800 − $200; $1,605 = $1,800 − $195). | **Weak tax guardrails** and **no everyday splits** (the only split today lives inside a tax-close allocation). |
| Closed tax years and issued lender periods remain editable, including through global actions such as re-running categorization rules over every date. | **No period lock or drift detection.** |
| No prior-year P&L columns. 2025 cash-basis property tax ($95,553.61) includes ≈ $47.1k paid in January 2025 and ≈ $47.8k in late December 2025 — apparently two levies — with no comparison or note to explain it. | **No comparative P&L or variance notes.** |
| 0 receipts across 228 maintenance-supply charges ($15,122.91: Amazon ≈ $4.4k, Lowe's card payments $3.2k, Home Depot $2.7k, Costco ≈ $2.7k plus a $1,203.16 Costco Travel booking); 0 bills. `/receipts` already supports phone-camera capture, but images only. | **Capture friction:** no PDF or email-in receipts, and `Bill` requires a `WorkOrder`. |
| 85 service payments (lawn care, cleaning, plumbing, repairs), 57 of them by Zelle from business checking. `Vendor` and `W9` documents exist, but nothing aggregates them. | **No 1099-NEC readiness.** |
| No cash flow statement, fixed-asset schedule or mileage log; shared overhead can't be spread across properties. | **Missing depth** — valuable, but not on the 2025 critical path. |

**Data readiness (not product gaps).** These block the lender package regardless of features and are handled in Phase 0:

- 0 ledger rows in 2026, 0 balance anchors, 0 debts, 0 balance items and 0 statement sets.
- 10 accounts have exactly one 2025 row each, with sequential masks (WF Checking X9855–X9859, WF Credit X5074–X5078) — they look like fixtures. 3 accounts have no rows, and a `test(to-delete)` project exists.
- 6 of 15 properties have no 2025 rows; memos describe two of them (Mason Ln, Pebble Beach) as vacant lots.
- A Lowe's business card is paid from checking (6 payments, $3,166.66) but isn't imported, so its purchases and balance are missing.
- There are no mortgage-interest rows and no escrow: property taxes are paid directly to the counties.

**Goal:** finish the 2025 close and a lender-ready 2026 package honestly — attribute every dollar to a real property or an explicit shared/personal unit, clear the unresolved queue through reviewed batches, and protect closed periods — then add ledger depth (splits, bills, 1099, cash flow, fixed assets, mileage) without weakening any existing invariant (immutable raw transactions, integer-cent disjoint bridges, explicit blockers, human sign-off).

---

## 2. Non-goals

1. **Live bank feed integrations** (Plaid, Finicity, Yodlee, SimpleFIN, etc.) — gated by external business registration/aggregator onboarding. File upload (CSV/Excel/PDF) and attended browser import remain the intake paths.
2. **Multi-user, CPA/Bookkeeper Advisor roles, or RBAC** — Backoffice remains single-owner (`userId`-scoped).
3. **Multi-entity portfolios and Form 8825 / partnership / S-corp returns** — single-entity scope per set/close is unchanged. (Open question 1: confirm Schedule E is the right regime for this owner.)
4. **E-filing, return preparation, or legal/tax advice** — Backoffice produces workpapers, schedules and CPA-ready CSV/PDF/XLSX; the owner or preparer files. Readiness reports are not filing determinations.
5. **Full accrual general ledger or a raw journal UI** — Backoffice stays cash basis with a small, explicit set of non-cash items (depreciation, deposit income, disposals). Statements that include them are labelled modified cash basis.
6. **Forms 1099-MISC (rents, attorney gross proceeds) and 1099-K** — listed for the preparer, not computed.
7. **Automatic accounting decisions** — the system computes and previews capitalization, depreciation, deposit retention and overhead spreading; the owner decides in the app (§4).

---

## 3. Feature tracks and requirements

Tracks are ordered by delivery phase (§5). Each ships behind a flag. A flag gates creation and UI only: once data exists, reads and enforcement never depend on it.

### Phase 1 — Close 2025 safely

#### Track A — Attribution & close throughput (R1)
*"Get the catch-all rows onto the right properties and clear 900 routine items in reviewed batches, not one click at a time."*

| Req | Pri | Requirement | Acceptance |
|---|---|---|---|
| **R1.1** | P0 | **Project accounting roles.** Each project is `STANDARD`, `SHARED_OVERHEAD`, `PERSONAL` or `UNATTRIBUTED`. Only `STANDARD` property projects can carry Schedule E candidate lines. `SHARED_OVERHEAD` is handed off as its own visible unit until a proration policy exists (R10.3). | Final approval rejects candidate lines on `UNATTRIBUTED`/`PERSONAL` projects, naming the count, dollars and fix. The onboarding overhead project defaults to `SHARED_OVERHEAD`. GMAS sets `Business` → `UNATTRIBUTED`, `Personal` → `PERSONAL`, `Property Overhead` → `SHARED_OVERHEAD`. Statement readiness stops asking for fixed-asset cost on non-`STANDARD` projects. |
| **R1.2** | P0 | **Bulk property attribution.** Suggest a property for rows on `UNATTRIBUTED` projects using three signals: memo addresses or names (e.g. "1980 Mason vacant lot", "3526 rock bluff"), recurring payee + amount history (county tax bills recur at near-identical amounts), and the payee's dominant property. The owner reviews them grouped by target property and approves once in the app. | Suggestions carry evidence and confidence, and write nothing. Approval applies only rows that haven't changed; if any changed, nothing applies and a fresh proposal is needed. It never runs invoice matching. Invoice- and bill-linked rows go to the exception list. |
| **R1.3** | P0 | **Bulk tax-close allocation (TC Phase B).** Derive a treatment, property and filing owner for each row from its category and project. Split rows into an approvable batch and an explicit exception list: catch-all/personal projects, mixed rent+deposit memos, net-rent memos, guardrail hits, already-allocated rows, matched movements. The agent may propose; the owner approves in the app. | Preview writes nothing and shows counts and dollars by treatment × property, with examples. Apply is all-or-nothing: it rejects if any row changed since preview, and a retry with the same key is a no-op. Each allocation records the category and project it was derived from; changing either later marks it stale (shown as unresolved). An applied batch can be reverted. |
| **R1.4** | P1 | **Batch statement-role apply with impact warnings.** "Apply selected" on the existing Step 3 list, with each role's side effects shown before applying. | Example: `LOAN_PRINCIPAL` on "Loan principal repayment" warns that 12 rows look like lease payments, and that $24,282.40 will show as an unexplained debt difference until a `Debt` with balances exists. Never auto-applies. Affected rows in locked periods are counted. |
| **R1.5** | P2 | **Batch movement-match confirm.** Same propose → app-approve → exception-list pattern, for exact opposite-leg proposals. | Legs with income/expense categories and refund-label conflicts are left out of the default selection (a false match removes income from the P&L). No 2025 work remains (100 matches saved); this is for 2026 onward. |

#### Track B — Security deposits (R2)
*"Show me what I hold per lease, and let the 2025 close finish."*

| Req | Pri | Requirement | Acceptance |
|---|---|---|---|
| **R2.1** | P0 | **Deposit lifecycle and substantiation.** Per-lease events: opening balance, held, returned, retained as income, applied to rent, and transferred to a renewal lease. Events link to bank rows wherever cash moved. One source of truth for the tax close (`depositRef`), the balance sheet and the roll-forward. | `Opening + Held − Returned − Retained − Applied ± Transferred = Closing` per lease, to the cent. Tax-close final approval accepts refundable-deposit lines linked to a lease and an event, replacing today's blanket block. Retained and applied amounts appear as non-cash rent income with explicit disclosure, never as bank activity. Amounts the lease designates as advance rent (including last month's rent) are income when received; recording a held amount equal to a rent multiple raises a warning. |

#### Track C — Guardrails (R3)
*"Catch costly misclassifications before my CPA or lender does."*

| Req | Pri | Requirement | Acceptance |
|---|---|---|---|
| **R3.1** | P0 | **Tax-rule guardrail engine.** One non-blocking warning registry shared by `/transactions`, tax-close readiness, Statements Step 3 and MCP previews; it absorbs the existing statement warnings. Rules key on category groups, roles and project roles before text. v1 rules: standard-mileage category with cash rows; standard mileage mixed with actual vehicle costs (per vehicle); lease booked as loan principal; interest booked as rent; deposit booked as rent; rent inside a deposit receipt; deposit equal to a multiple of rent; rent received net of a tenant-paid expense; property tax on a non-`STANDARD` project; property tax paid twice in one year (informational). | On the 2025 replay it flags at minimum: all 50 standard-mileage rows, the 12 lease rows, the 12 interest rows, the rent-in-deposit receipts ($2,940, $360), the deposits equal to a rent multiple ($2,940, $4,040), the two net-rent receipts, the 11 property-tax rows on `Business`, and the January/December property-tax pairs. It raises nothing on the Atmos Energy "Gas" utility rows or the "DEPOSITO" bank deposits. Each warning names transaction IDs, dollars, the reason and a deep link. Warnings never block or reclassify. |

#### Track D — Period locks & drift detection (R4)
*"Once I close 2025 or issue a lender package, nothing should move underneath it — or I should be told."*

| Req | Pri | Requirement | Acceptance |
|---|---|---|---|
| **R4.1** | P0 | **Period lock.** The owner sets `lockedThroughDate` from Settings, tax-close final approval or statement issue. Every write to dated rows on or before that date is rejected (`409 PERIOD_LOCKED`). That covers app routes, MCP, background jobs and cascades: account/project/category deletes, rules re-apply, payee category cascades, change sets, splits, allocations, movement matches, anchors, debt balances, balance items, deposit events, depreciation and mileage. Notes and tags stay editable. | Imports skip and report locked-period rows instead of failing the file. Unlocking or moving the date back is app-only, with a written reason in an append-only log. MCP can read the lock but never change it. |
| **R4.2** | P0 | **Drift detection.** Global changes that can't be locked row by row (category roles, group tax types, category merges) show how many locked-period rows they affect before saving. Each frozen tax-close or statement snapshot in a locked period is compared against its live inputs. | A "closed period changed since snapshot rev N" banner (and MCP field) appears whenever live inputs differ. Frozen snapshots never change. |

#### Track E — Comparative P&L (R5)
*"Show this year next to last year, and let me explain the big swings."*

| Req | Pri | Requirement | Acceptance |
|---|---|---|---|
| **R5.1** | P0 | **Comparative P&L (completes FS-R8).** Columns `YTD Current \| Prior YTD \| Variance $ and % \| Prior full year`, aligned by group and category across UI, MCP, PDF and XLSX. Owner-entered variance notes print in the notes. | Each column is classified and badged on its own (complete/partial/empty). Prior-period problems never become current-period blockers. If an issued prior-year package exists, the notes state any difference from it. Previously issued snapshots still render byte-identically. |

### Phase 2 — Ledger depth, capture & 1099

#### Track F — Everyday splits & debt payment splits (R6)
*"Split a rent receipt into rent and deposit, gross up rent received net of a repair, and split a loan payment into principal and interest."*

| Req | Pri | Requirement | Acceptance |
|---|---|---|---|
| **R6.1** | P0 | **Everyday splits.** Any transaction can be split into 2+ lines. Each line has a signed amount (mixed signs allowed, e.g. +$1,800 rent / −$200 repair), a category, a project and an optional debt link. Raw `Transaction.amount` stays immutable. Splits are the single source of category and project; tax-close allocations reference split lines. | `Σ lines === transaction amount`, enforced in the pure core and the database. One shared ledger-line view feeds every surface (statements, tax close, accountant export, dashboard, pivot, MCP summaries), and totals by category and project match across all of them. Rules, inline edits and MCP edits can't overwrite a split row's category or project. |
| **R6.2** | P1 | **Statement-driven debt payment splits.** A payment rule per `Debt` matches outflows and proposes principal/interest splits. Principal comes from the lender's dated balances (the balance reduction between statements), with an optional year-end true-up to Form 1098 interest. | Never invents a balance: without two dated balances, only owner-entered fixed splits are allowed. Payments that differ from the scheduled amount (e.g. the two $1,000 vehicle-loan payments) are flagged as possible extra principal. Leases can't be targeted, because they aren't debt. |
| **R6.3** | P2 | **Escrow accounts** — deferred until there's a user with escrowed mortgages (the pilot has none). The design is kept in the SDD appendix. | — |

#### Track G — Direct bills & receipt capture (R7)
*"Forward a plumber's invoice or an e-receipt without creating a work order first."*

| Req | Pri | Requirement | Acceptance |
|---|---|---|---|
| **R7.1** | P1 | **Direct vendor bills.** A bill can attach to a work order (unchanged) or stand alone under a vendor + property. Bills are evidence and payables tracking only; they never enter the cash-basis P&L or tax close. | Existing work-order bill flows are unchanged. A standalone bill takes one modal (vendor, property, amount, due date, optional PDF) and can be linked to its payment row. Direct bills appear in `list_bills`. |
| **R7.2** | P1 | **Email-in receipts and bills.** Each owner gets a rotatable, unguessable forwarding address. Attachments (PDF/images) and receipt-shaped HTML email bodies become `Receipt` rows with transaction-match suggestions. An invoice-shaped document becomes a draft `Bill` when its vendor already exists. | Most emails are processed within 2 minutes; the rest are picked up by the next scheduled drain (every 10 minutes). Duplicates (webhook retries, repeat forwards) create nothing. Mail from addresses not verified as the owner's is labelled "unverified sender" and never auto-linked. Nothing from an email creates a vendor, payment details or a ledger change. |
| **R7.3** | P2 | **Quick-capture page (`/capture`).** An installable shortcut to the existing camera capture, plus PDF upload and a property tag. | ≤ 3 taps from the home screen to a queued receipt. |

#### Track H — 1099 readiness (R8)
*"Tell me in January which contractors may need a 1099 and what I'm missing."*

| Req | Pri | Requirement | Acceptance |
|---|---|---|---|
| **R8.1** | P1 (date-bound) | **1099-NEC readiness report.** Aggregates payments to vendors (via `Payee → Vendor` links) in service categories only, excluding all card (credit and debit) and payment-app payments. Includes versioned thresholds ($600 for 2025, $2,000 for 2026, inflation-indexed from 2027), vendor tax classification, W-9 and TIN status, and unlinked payees over the threshold. | Usable by Jan 15, 2027 for TY2026 forms due Feb 1, 2027; ships alone if Phase 2 slips. Results are labelled "potentially reportable": reporting applies only to payments in the course of a trade or business, which the preparer determines. Goods (Home Depot, Amazon, Lowe's), insurance, taxes, utilities, transfers, card payments and loans never appear as candidates. MCP sees TIN status only, never digits or addresses. The CPA-ready CSV is an app-only download. |
| **R8.2** | P2 | **W-9 request portal** — deferred. Its requirements (private storage, encrypted TINs, single-use tokens, fail-closed secrets) are in the SDD. | — |

### Phase 3 — Statements & property depth

#### Track I — Statement of cash flows (R9)

| Req | Pri | Requirement | Acceptance |
|---|---|---|---|
| **R9.1** | P1 | **Statement of cash flows** (operating, investing, financing), built from the same classification and tied to cash-account anchors. Every non-cash item (depreciation, deposit income, disposal gains) is shown as its own adjustment. Confirm with the lender that it's required (FS-PRD open question 3). | Opening cash + net change + explicitly labelled reconciling lines (out-of-scope transfers, unclassified) = closing cash. Any remaining "unreconciled cash difference" equals the roll-forward break and is never plugged. Included in preview, frozen snapshot, PDF and XLSX, with the credit-card policy disclosed. |

#### Track J — Property accounting depth (R10)

| Req | Pri | Requirement | Acceptance |
|---|---|---|---|
| **R10.1** | P1 | **Fixed asset schedule.** Per-property assets with correct classes: land; residential building, 27.5-yr (including structural improvements such as roofs and HVAC); land improvements, 15-yr; appliances/carpet/furniture in rentals, 5-yr; office furniture, 7-yr; vehicles. Each asset records placed-in-service date, cost, prior accumulated depreciation and the preparer's bonus/§179 elections. | Shows a **recommended** schedule labelled "Form 4562 governs". Promoting repairs to assets, posting depreciation and disposals are human-only, in the app. Promotion reclassifies the source rows, so nothing is both expensed and capitalized. A property's fixed assets come from either the schedule or legacy balance items, never both. Land is never depreciated. |
| **R10.2** | P1 | **Mileage log (`/mileage`).** Trips with date, property, purpose, miles, round trip and vehicle. IRS rates are looked up by trip date (2026: 72.5¢ Jan–Jun, 76¢ Jul–Dec). | The deduction appears only in the tax close (per property, Auto & travel), never in the book P&L, cash totals or cash flow. Each trip records whether it was logged at the time or reconstructed; agent-entered trips are marked reconstructed. |
| **R10.3** | P2 | **Shared-overhead proration.** An owner-saved, versioned policy spreads `SHARED_OVERHEAD` rows across `STANDARD` properties by one of: equal, units, square feet, gross rent, or custom integer weights. Shares are weighted by days owned in the year, and land/vacant lots are excluded by default. Tax close only in v1. | `Σ prorated = overhead total` to the cent (largest remainder). Never mutates source rows. Exports a schedule showing the policy revision, weights and days. |

---

## 4. Human-in-the-loop governance

Every capability obeys the three-tier contract from TC-PRD §5 and FS-PRD §6, plus the owner decision recorded on 2026-11-30 (property-reassignment SDD §10): MCP approval prompts are acceptable for a single side-effect-free change, but **browser-session approval remains required for anything bulk or consequential.**

| Tier | Examples in this PRD | Rule |
|---|---|---|
| **Automatic (deterministic)** | Split sum validation, ledger-line expansion, cash-flow assembly and identity, comparative variance, proration math (preview), guardrail detection, lock enforcement, drift detection, 1099 payment-method exclusion | Pure TypeScript, integer cents, property-tested |
| **Assisted (agent may propose; owner approves)** | Bulk attribution, bulk allocation, movement batches and debt payment split batches, all approved in the browser. Single-row changes keep their existing contracts (`apply_allocation`, `update_category`, property-change intents). Owner-stated data entry through MCP (mileage trips, existing assets from a prior Form 4562) is recorded with provenance. | Preview returns exact counts, dollars and exceptions. No silent writes. A stored intent, fingerprint check and idempotency key are verified at apply. |
| **Human-only (app-only, attended)** | Approving any batch, batch role apply, recording retained/applied deposits, promoting to assets, posting depreciation, disposals, saving a proration policy, setting or unlocking a lock, variance notes, sending W-9 requests, issuing statements, final tax-close sign-off | Session cookie + same-origin check; unreachable from MCP |

> **Amendment (2026-12-06):** supersedes the browser-only restriction in this section for deployments with `MCP_DIRECT_APPROVAL_ENABLED=1`: batch approvals and batch role apply are additionally resolvable through the MCP client after the owner confirms the exact effects in-conversation — same stored intent, fingerprint/CAS, idempotency and ownership checks; browser review remains available at every review path. All other human-only items remain app-only. See the session handover and `docs/mcp-product-parity.md` execution modes.

### Amendments to sibling PRDs

- **TC-PRD R4** ("shared overhead flagged for preparer allocation, never auto-spread"): shared overhead stays a separate, visible unit by default. R10.3 lets the owner spread it only through a saved, versioned policy with a printed schedule.
- **TC-PRD §7 and FS-PRD §7** (depreciation calculation and amortization schedules are non-goals): a recommended depreciation schedule is computed for review, but the preparer's figures govern and posting is human-only. No amortization schedule is treated as truth; R6.2 derives principal from lender balances.
- **Tax-close final approval:** the blanket refundable-deposit block is replaced by R2.1's substantiation rule, and the property check is tightened by R1.1.

---

## 5. Phased delivery

| Phase | Scope | Unlocks | Flags |
|---|---|---|---|
| **0 — Data readiness** (owner + agent, no code) | Import Jan–Nov 2026. Confirm account scope (single-row and empty accounts, the Lowe's card). Archive the test project. Decide project roles. Collect 2025-12-31 and as-of statements for anchors, vehicle-loan statements and the lease deposit list. Confirm the filing regime with the preparer. | Everything for 2026, and an honest scope for 2025 | — |
| **1 — Close 2025 safely** | Tracks A–E (R1.1–R1.4, R2.1, R3.1, R4.1–R4.2, R5.1) | The 2025 close reaches final approval, locked and drift-checked; YoY P&L for the lender | `CLOSE_VELOCITY_ENABLED`, `DEPOSIT_LIFECYCLE_ENABLED`, `PERIOD_LOCKS_ENABLED`; R5.1 under `FINANCIAL_STATEMENTS_ENABLED` |
| **2 — Ledger depth, capture & 1099** | Tracks F–H (R6.1–R6.2, R7.1–R7.2, R8.1) | Splits everywhere, bills and email-in, TY2026 1099 readiness | `LEDGER_SPLITS_ENABLED`, `INBOUND_RECEIPTS_ENABLED`, `TAX_1099_ENABLED` |
| **3 — Statements & property depth** | Tracks I–J (R9.1, R10.1–R10.3) | Cash flow statement, fixed assets, mileage, overhead proration | `PROPERTY_ACCOUNTING_ENABLED`; R9.1 under `FINANCIAL_STATEMENTS_ENABLED` |
| **Deferred** | R1.5, R6.3 (escrow), R7.3 (capture page), R8.2 (W-9 portal) | — | — |

R8.1 is date-bound. If Phase 2 can't ship by Jan 15, 2027, ship R8.1 on its own: it's read-only and depends only on the 2026 import and payee→vendor links.

**Current sequencing (2026-12-09):** Phase 0/§8 data readiness is **deferred until the owner's material arrives (about a week)**. The deliverable before arrival is container readiness (top-of-file focus box): intake, preview and worklist paths proven on synthetic fixtures so the incoming records/documents can be staged, reviewed and applied without improvisation. Arrival then starts the staged sequence — intake → preview → owner review → apply → H5 — and the Jan 15 / Feb 1, 2027 dates apply from that point as downstream gates.

**Phase 2 execution plan:** [roadmap](./roadmap-accounting-depth-phase-two.md) — checkpoints A–F, human gates H1–H5, the 1099 window and the data track (proposed 2026-12-06; approved for execution 2026-12-07).

---

## 6. Success metrics (GMAS pilot; baselines as of 2026-12-04)

1. **Attribution:** ≈ $45.4k of property-specific 2025 expenses (~240 rows) on `Business` → $0 on `UNATTRIBUTED` projects. Shared overhead sits on a `SHARED_OVERHEAD` project.
2. **Close throughput:** 901 unresolved → 0, through approved batches plus the exception list. Every candidate line is on a `STANDARD` property or the shared-overhead unit, with a filing owner. Instrument rows per approval and approvals per close.
3. **2025 final approval is reachable:** no structural blocker remains (deposits are substantiated; catch-all lines are rejected with a named fix).
4. **Guardrail accuracy:** the 2025 replay meets R3.1's acceptance list, with no false positives on the named utility and bank-deposit rows.
5. **Lock integrity:** zero changes to locked-period dated rows from any writer in the SDD §3.7 coverage table. The drift banner appears whenever a closed period's inputs change.
6. **Lender package (after Phase 0):** FY2026 YTD P&L with `PRIOR_YTD` and `PRIOR_FY` columns, balance sheet and debt schedule, byte-identical across preview, PDF and XLSX. In Phase 3, the cash flow statement ties by its identity.
7. **1099 (TY2026):** readiness report available by Jan 15, 2027, with no card/app payment or goods purchase appearing as a candidate.
8. **Zero regressions:** with splits present, totals by category and project are identical on every surface, and existing unit and Postgres invariants pass 100%.

---

## 7. Risks

| Risk | Mitigation |
|---|---|
| Catch-all or personal projects passing as Schedule E properties | R1.1 roles; final-approval check; bulk exceptions |
| Two split mechanisms disagreeing | Splits are canonical; allocations reference split lines and go stale on change (R6.1) |
| Bulk allocations going stale after recategorization | Derived-from fields; stale allocations show as unresolved (R1.3) |
| Closed periods drifting through global changes | Database lock enforcement, affected-row warnings and drift detection (R4) |
| Non-cash items breaking the equity tie or the cash flow | One non-cash item registry feeds the P&L, balance sheet and cash flow (SDD §3.5) |
| Agent overreach on consequential writes | MCP only proposes; batches need browser approval (§4) |
| Email-in used for payables fraud | Sender-trust labels; no vendor or payment-detail creation; no auto-links for unverified senders |
| W-9 and TIN exposure | Encrypted TINs, private storage, status-only MCP; portal deferred |
| Missing the 1099 window | R8.1 is date-bound and can ship alone |
| Scope size (10 tracks) | Each phase is independently valuable; a Deferred list; per-phase release gates in the SDD |

## 8. Dependencies

- The Phase 0 data work (2026 import, anchors, debts, lease deposits, account scope).
- The change-set and property-change approval infrastructure, including retention and erasure jobs, must be enabled before R1.2 and R1.3 ship.
- The Neon credential must be rotated before TINs are stored (a gate carried over from the sibling SDDs).
- A deploy path for database triggers and views: `docs/sql` scripts applied after `prisma db push`, in CI and production.

## 9. Open questions (owner / preparer)

1. **Entity and regime:** is Schedule E (individual or disregarded entity) the right regime for this portfolio? FS-PRD open question 1 is still unresolved; confirm with the preparer before Schedule-E-specific outputs ship.
2. **Project roles:** which of `Business`, `Property Overhead` and `Personal` are catch-all, shared overhead or personal?
3. **Account scope:** are the 10 single-row accounts and the 3 empty accounts real? Should the Lowe's card be imported?
4. **Vehicles:** standard mileage or actual expenses, for which vehicle, and at what business-use share? Are the Nissan lease and the BofA vehicle loan business costs?
5. **2025 1099s:** were any required or filed for the 2025 Zelle payments to contractors?
6. **Vacant lots:** are Mason Ln and Pebble Beach held for investment or for rent? This affects Schedule E eligibility and proration.
7. **Lender:** is a cash flow statement required? Prior-year comparatives?
8. **2025 substantiation:** would retailer order-history exports (Amazon, Home Depot, Lowe's) work better than photos for the 228 supply charges?
9. **Deposits:** what are the lease-level deposit amounts for opening balances? Was the Rockbluff $4,040 first and last month's rent?

---

## 10. Revision 2 changes (2026-12-04)

Rev. 1's baselines were corrected against the live books:

- The 100 movement matches were already saved.
- Step 3 shows 6 role suggestions, not 7.
- Camera capture already exists.
- Receipts use OpenRouter vision, not Mistral.
- The `Business` property-tax rows are per-property bills, not lump sums.
- The pilot has no mortgages or escrow.
- Supplies are mostly Amazon, Lowe's and Costco, not Home Depot.

Requirements were renumbered by phase:

| Rev. 1 | Rev. 2 | Change |
|---|---|---|
| — | R1.1, R1.2, R4.2 | New: project roles, bulk attribution, drift detection |
| R1.1 / R1.2 / R1.3 | R1.3 / R1.4 / R1.5 | Allocation via app-approved batches; roles P0 → P1 with warnings; movements P0 → P2 |
| R5.2 | R2.1 | P1 → P0 and moved to Phase 1 (critical path for the 2025 close) |
| R6.2 | R3.1 | Rules corrected against pilot data |
| R7.1 | R4.1 | Phase 4 → Phase 1; full writer coverage |
| R8.1 | R5.1 | Adds variance notes and per-column readiness |
| R3.1 / R3.2 / R3.3 | R6.1 / R6.2 / R6.3 | Splits canonical on a shared ledger-line view; debt splits statement-driven; escrow deferred |
| R2.1 / R2.2 / R2.3 | R7.1 / R7.2 / R7.3 | P0 → P1 / P1 / P2; email-in corrected (HTML bodies, PDFs, sender trust) |
| R9.1 | R8.1 / R8.2 | Read-only report at P1, date-bound; W-9 portal deferred |
| R8.2 | R9.1 | P0 → P1; non-cash items and the tie-out identity defined |
| R5.1 / R6.1 / R4.1 | R10.1 / R10.2 / R10.3 | Asset classes and mileage rates corrected; proration P2, tax close only |
