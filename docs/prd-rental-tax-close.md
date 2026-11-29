# PRD: Rental tax-year close

**Status:** Proposed · **Users:** Rental owner/bookkeeper and their tax preparer · [System design](./sdd-rental-tax-close.md)

## Problem and outcome

In the 2025 workpapers (owner-supplied `2025-tax-workpapers.xlsx`, not committed to this repo), all 1,101 transactions had categories and agreed with the accountant export. Yet none of the 26 accounts had verified statement coverage, $67,188.82 of net expense-coded activity sat in “Business,” and one $2,940 receipt described both rent and a deposit. A fully categorized ledger still could not answer the preparer’s first questions: *Are the books complete? Whose income or expense is this? What supports it?*

**Goal:** Let an owner hand a preparer a dated set of rental workpapers in which every account period has a known status and every reported dollar can be traced to a bank entry, its treatment, and supporting evidence.

## Owner-to-preparer workflow

| Priority | Owner or preparer can… | Acceptance criterion |
|---|---|---|
| P0 · Reconcile | Compare an account’s statement with the ledger and see missing periods, unmatched entries, and balance differences. | A missing statement stays **unverified**, even in a zero-activity month. A period is **reconciled** only when statement entries and balances tie, with any timing items documented. |
| P0 · Split and assign | Divide a bank entry among rent, refundable deposits, or expenses, and assign each portion to a property and legal owner. | A split must equal the original signed amount to the cent. The owner can leave an unknown portion unresolved. Moving rent out of a deposit updates the rent report and deposit balance together. |
| P0 · Explain the totals | See gross activity, internal transfers, card settlements, deposit movements, candidate tax lines, and unresolved amounts in one report. | Settling a card never creates a second deduction for the purchase. Every dollar appears once in the bridge; unknowns are visible and excluded from candidate tax lines. |
| P1 · Hand off a version | Export the property totals, source references, reconciliation status, and open questions the preparer reviewed. | Preview and download for the same version agree to the cent, even after later edits. A draft with open items is clearly labeled. |

## Delivery and success

**First release:** Ship reconciliation and splits in the app, with MCP read/preview support and user-confirmed corrections. **Next:** Add movement matching, the bank-to-tax report, and a versioned accountant export. Start with USD rental books; leave depreciation calculations, household tax estimates, and e-filing to tax software. Flag missing asset and loan schedules in the handoff.

**Pilot test:** Replay 2025. All 26 accounts must have explicit period statuses; the mixed receipt must stay open until evidence supports a split; the 176 card-payment rows must remain traceable without generating rent or expense. Have the preparer trace one property total back to its source rows without a separate spreadsheet.
