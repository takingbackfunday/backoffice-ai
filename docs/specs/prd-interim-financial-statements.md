# PRD: Interim Financial Statements: YTD Income Statement and Balance Sheet (Lender Package)

**Status:** Implemented (shipped behind `FINANCIAL_STATEMENTS_ENABLED`; no real lender package issued yet) · **Users:** Owner (rental/freelance), their lender or credit analyst, and their tax preparer · **Assistant:** AI agent via Backoffice MCP (proposes; never issues) · **Companion:** [SDD](./sdd-interim-financial-statements.md) · **Sibling:** [Tax-Year Close PRD](../proposals/prd-rental-tax-close.md)

## 1. Problem

An owner applying for a small-business loan has to hand the lender a **year-to-date income statement (P&L)** and a **balance sheet dated the same day**, plus a **business debt schedule**. Most lenders want these signed and dated within 90 days of the request. SBA 7(a) allows up to 120 days before submission (SOP 50 10 8.1). Lenders also want year-end statements or tax returns for prior years. Backoffice already holds the ledger, categories, properties, leases and a tax-close engine, but it cannot produce either statement:

- **No balances anywhere.** `Account` has no opening or as-of balance. Dashboard "net worth" is just the sum of transactions, which is not a balance. The only balances are `StatementPeriod.opening/closingBalance` inside a tax close, and they are seeded as `0.00`.
- **No liabilities model.** Credit cards are only `AccountType.CREDIT_CARD`. Mortgages exist only as an undated `PropertyProfile.mortgageBalance`. There is no debt schedule, no loan type and no shareholder loan.
- **No fixed assets.** `PropertyProfile.purchasePrice` exists, but there is no accumulated depreciation and no capital improvements.
- **No equity roll-forward.** "Owner's draw / distribution" exists as a category. Owner contribution, loan proceeds and capital purchase categories do not.
- **Reports are tax-shaped or cash-shaped.** `summarize_transactions` says itself that it is "not a profit or net-worth report". The accountant workbook only excludes rows labelled `Account transfer`. The tax close is rental/Schedule E and annual.

**Live baseline (verified 2026-12-03, read-only via MCP):**

| Item | State |
|---|---|
| Accounts | 26 USD accounts: 15 credit cards, 11 checking, savings or business checking |
| Projects | 15 property projects plus `Business`, `Personal` and `Property Overhead` |
| 2026 ledger rows | **0**. The ledger ends 2025-12-30. A YTD 2026 statement is impossible until Jan–Nov 2026 is imported. |
| 2025 ledger rows | 1,101 (in $253,397.26 / out $330,571.37), all categorized |
| 2025 tax close | One, `DRAFT`, all periods unverified |
| Category quality | Some known misclassifications, e.g. "Interest Earned" booked as `Rents received` |

**Goal:** a short, guided flow that turns the existing ledger into a **lender-ready, owner-signed interim package**:

- P&L from Jan 1 to the as-of date
- Balance sheet at the as-of date, with the prior year-end as a comparative
- Debt schedule
- Notes

Every figure must trace to ledger rows or dated, evidenced balances, and the balance sheet must balance because the books are complete, not because equity was used as a plug.

## 2. Fit with what exists (not a new engine)

| Need | Reuse | New, kept small |
|---|---|---|
| Rows in scope | Accounts × date range, as in `financeExportWhere` and the accountant export | — |
| What each row is | Category group `taxType` (income/expense/non_deductible). Active tax-close allocations and `MovementMatch`es take precedence. | `Category.statementRole` for the non-P&L categories (transfer, card payment, draw, contribution, loan principal, deposit, capital purchase) |
| Cash and card balances | Entered `StatementPeriod` balances are read through as anchors | `AccountBalanceAnchor`: a dated balance with evidence, for statement cycles that are not month-end |
| Debts | `PropertyProfile` links debts to collateral | `Debt` and `DebtBalance`, matching the lender's debt-schedule columns |
| Fixed assets | `PropertyProfile.purchasePrice/purchaseDate` as a suggested starting point | `BalanceItem`: owner-entered cost, improvements, accumulated depreciation and other assets or liabilities |
| Deposits held | Active `Lease.securityDeposit`, plus deposit-role ledger movements as a cross-check | — |
| Freeze and export | `snapshot.ts` canonical JSON and hash, XLSX via SheetJS, PDF via `@react-pdf/renderer` | `FinancialStatementSet` and `FinancialStatementSnapshot` |
| Workflow UX | The tax close's readiness, blockers and `nextActions` pattern, and its MCP read-first, app-signs split | `/financial-statements` page and a few MCP tools behind one flag |

**What makes this tractable in a week:** a lender P&L is entity-level. Per-property attribution (the 722 mixed `Business` rows) and Schedule E treatment allocation are **not** prerequisites, so they appear only as optional columns. Only classification (P&L line vs. balance-sheet movement) and completeness block the package.

## 3. The flow (five steps, one page)

`/financial-statements/[setId]` has one readiness rail with steps 1 to 5. Each step shows its live blockers, and the agent can drive every read through MCP.

1. **Scope.** Choose:
   - The entity name as it appears on the loan application, entered by the owner and never inferred.
   - The basis: **cash** by default. Accrual is out of scope for v1.
   - The fiscal year (calendar) and the as-of date, a month-end defaulting to the latest one, with a "dated within 90 days" badge.
   - The in-scope accounts.
   - Projects to treat as **personal / owner** (e.g. `Personal`). Their rows go to equity, not the P&L.
   - The comparative columns.
2. **Books complete.** Coverage per account through the as-of date, with an import CTA linking to `/upload`.
   - Opening and closing balance anchors per account, with an "enter from statement" form.
   - A per-account **roll-forward tie**: opening anchor + ledger activity = closing anchor, to the cent.
   - An account that doesn't tie points to missing or duplicate imports in that account. It is the fastest completeness test available, and needs only two statements per account.
3. **Classified.**
   - Unclassified rows: uncategorized, legacy labels, and `non_deductible` categories without a role. Each links to the transactions view prefiltered.
   - Internal transfers that don't net to zero across in-scope accounts, meaning money left or entered the scope. The owner decides whether each is a draw or a contribution.
   - Warnings: income booked on the personal project, interest booked as rent, and capital-looking repairs above a threshold. Warnings never block.
4. **Assets & debts.**
   - Debt schedule rows (creditor, type, original amount and date, rate, payment, maturity, collateral, status) and a dated balance for each.
   - Property cost basis and accumulated depreciation, pre-filled from `PropertyProfile` as suggestions to confirm, and taken from the prior-year depreciation schedule (Form 4562) when available.
   - Deposit liability compared with active leases.
   - Mortgage check: if a debt's balance fell but no principal role activity exists, the system flags that "principal may be booked as interest expense".
5. **Review & issue.**
   - Shows the P&L, the balance sheet with its **equity tie**, the debt schedule and notes.
   - **Freeze draft** creates a hashed snapshot that the agent may also create.
   - **Issue** is app-only. It needs owner attestation (name, title, date, "true and complete to the best of my knowledge"). Any remaining blocker must be resolved or waived with a written explanation, which is printed in the notes.
   - Export as PDF (for the lender) and XLSX (with detail).

## 4. Outputs

**Income statement:** cash basis, from Jan 1 to the as-of date.

- **Columns:** YTD current; same period prior year (P1); prior full year (P1).
- **Revenue:** one line per income group, expandable to categories.
- **Operating expenses:** one line per expense group. These are the existing Schedule-E/C groups, so the P&L ties naturally to the tax return the lender compares it against.
- **Net operating income**, then interest, then **net income**.
- **Depreciation:** a separate non-cash line, and only if the owner enters an estimate.
- **Memo (P1):** EBITDA and cash available for debt service, which is net income + interest + depreciation + amortization, with annual debt service and DSCR from the debt schedule. Labelled "for discussion; lender computes its own".

**Balance sheet:** at the as-of date, with the prior year-end as a comparative.

| Section | Lines |
|---|---|
| **Assets** | Cash per deposit account, from anchors rolled to the date. Fixed assets: cost + improvements − accumulated depreciation, per property. Other owner-entered assets. |
| **Liabilities** | Credit-card balances owed, per card. Mortgages and loans, from the debt schedule. Tenant security deposits held. Other owner-entered liabilities. |
| **Equity** | Opening equity (prior year-end, computed) + YTD net income + contributions − draws = expected equity. This is compared with assets − liabilities, and any **Unreconciled difference** is shown as its own line, never hidden. |

**Debt schedule:** one row per debt, including credit cards and owner or shareholder loans. Total balance must tie to the liabilities on the balance sheet.

**Notes page:**

- Basis of accounting and the "prepared by management; unaudited; not reviewed or compiled by a CPA" disclaimer.
- Scope (accounts and personal projects excluded), the as-of date and the cutoff of the data.
- Anchors and their evidence, waivers with explanations, and open items.
- The content hash and the owner attestation with signature line.

## 5. Requirements (MECE, one lender question each)

| # | Question | Pri | Requirement | Acceptance |
|---|---|---|---|---|
| R1 | Is the period complete? | P0 | Coverage per account through the as-of date, with the last observed row date. Zero-activity months need an owner confirmation. | No in-scope account is silent past its last statement without a confirmation. |
| R2 | Are balances real? | P0 | Dated `AccountBalanceAnchor` with an evidence note and a source of statement, online balance or owner. Entered `StatementPeriod` balances count as anchors. | Each in-scope account has an anchor at or before the opening date and one at or near the as-of date. Roll-forward ties to $0.00 or the account is a blocker showing the difference. |
| R3 | What is each dollar? | P0 | Every in-scope row lands in exactly one line: revenue, expense, or a balance-sheet movement (transfer, card payment, draw, contribution, loan principal, loan proceeds, deposit held or returned, capital purchase), or `unclassified`. Precedence: active allocation > movement match > category role or taxType. | Disjoint bridge: lines sum to gross ledger activity. Unclassified = $0 to issue without waiver. |
| R4 | What do you own? | P0 | Cash from anchors. Fixed assets from owner-confirmed entries; `PropertyProfile` only pre-fills. Other assets as entries. | Every in-scope property has cost and accumulated depreciation, or is explicitly excluded with a reason. |
| R5 | What do you owe? | P0 | Debt schedule with dated balances. Cards come from anchors. Deposits come from leases, with a ledger cross-check. | Debt schedule total = balance-sheet debt total. Each balance is dated within 31 days of the as-of date or flagged. |
| R6 | Does it balance honestly? | P0 | Equity roll-forward against net assets. The difference is shown, and diagnostics point to the accounts or rows causing it. | Issued package has a $0.00 difference or a signed, printed explanation. |
| R7 | Can the lender rely on it? | P0 | Frozen snapshot: preview = PDF = XLSX to the cent. Owner attestation. Drafts watermarked "DRAFT". | Re-download after later edits is byte-identical. |
| R8 | How does it compare? | P1 | Comparative columns, plus the prior-year-end balance sheet from the same engine. | The prior-year column equals a fresh run for that range. |
| R9 | Will it match the tax return? | P2 | Bridge of book net income to the filed return (depreciation, capital items, personal), entered by the preparer. | Each difference is itemized. |

## 6. Human-in-the-loop (inherits the tax-close PRD §5)

| Tier | Examples |
|---|---|
| **Automatic** | Sums, roll-forward ties, transfer netting, the equity tie, coverage, and hashing |
| **Assisted** (preview, then approve) | Suggested `statementRole` for existing categories, matched by seed name. Cost basis pre-filled from `PropertyProfile`. Suggested draw/contribution for out-of-scope transfers. |
| **Human-only** | Entity name and scope, which projects are personal, every balance anchor and debt balance, depreciation, capital vs. repair, waivers, and **Issue** |

The agent may create sets, preview them and freeze drafts with `finance:write`. It never issues a package, never invents a balance, and never describes a draft as reviewed, audited or approved.

## 7. Non-goals (v1)

- Accrual basis, A/R and A/P aging as balance-sheet lines (they appear as memo only), and non-calendar fiscal years.
- Multi-currency statements. A set must be single-currency, as tax-close final approval is today.
- Personal financial statement (SBA Form 413), projections, and filling in SBA forms. The owner's lender template is filled by hand from our PDF.
- Depreciation calculation, amortization schedules, and audit, review or compilation. Sending files to lenders. Downloads stay authenticated and the owner shares them.

## 8. Delivery plan

The owner needs this within a week, so data readiness runs in parallel with the build.

| Track | Day | Work |
|---|---|---|
| **Data** (owner + agent, existing tools) | 1–3 | Import Jan–Nov 2026 for every in-scope account (CSV/PDF via `/upload`). Collect Dec-2025 and Nov-2026 statement balances, mortgage statements, the 2025 depreciation schedule, the lease deposit list and property purchase details. Fix known misclassifications. |
| **Build A** | 1–3 | Schema (additive), pure engine, preview service, `preview_financial_statements` MCP read. The agent can already show blockers and draft figures. |
| **Build B** | 3–4 | Page with the 5-step rail, anchor/debt/balance-item forms, freeze, PDF and XLSX. |
| **Issue** | 5 | Owner review, waivers, attestation, issue, and hand the PDF to the lender. |
| **Later** | — | R8 comparatives (if they slip from week one), R9, accrual, multi-entity. |

**Fallback if Build B slips:** the Build A preview over MCP plus the existing accountant workbook gives the owner exact figures to paste into the lender's own P&L and balance-sheet template. Nothing about the data work is wasted.

## 9. Open questions (owner)

1. **Entity:** who is the borrower? A sole proprietor holding the rentals personally, or an LLC/corp? A `GMAS Properties` name appears in transfer descriptions, but we do not infer an entity from it. Does the package cover one entity or several affiliates?
2. **Scope:** which of the 26 accounts are business? Should `Personal`, and any other projects, be treated as owner equity?
3. **Lender format:** does the lender, or the SBA lender if this is SBA, supply its own templates and a required as-of date? Is a prior-year-end balance sheet also required?
4. **Debts:** which mortgages, HELOCs, vehicle loans, lines of credit or owner loans exist? Are statements available for each?
5. **Assets:** purchase price and date for each property, improvements, and accumulated depreciation from the 2025 return.
6. **Statements:** can the owner supply Dec 2025 and Nov 2026 statements, or online balances, for every in-scope account this week?

## 10. Risks

| Risk | Mitigation |
|---|---|
| Equity used as a plug | The difference is a visible line, plus R6 diagnostics |
| Card cycle dates are not month-end | Dated anchors, rolled through ledger activity |
| Mortgage payment booked fully as interest | Debt-balance vs. principal-role check |
| Repairs that should be capitalized | Threshold warning, owner decides |
| Stale package | 90/120-day badge, with the as-of date printed on every page |
| Confusion with tax figures | Notes say "book, cash basis, not tax return figures"; R9 bridges the two later |
