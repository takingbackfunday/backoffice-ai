# SDD: Rental tax-year close

**Status:** Proposed · **Companion:** [Product requirements](./prd-rental-tax-close.md) · Tool and record names below are proposed additions.

## Design

Keep the imported bank row as the source of amount, currency, and account. Add a **tax-close service** shared by the app, MCP, and accountant export so all three use the same reconciliation and reporting rules. Scope each close to a workspace, tax year, explicit accounts, and filing owner(s). A project identifies a property or activity; it does not establish legal ownership.

| Record | Purpose |
|---|---|
| `StatementPeriod` / `StatementLine` | Account, period, currency, opening/closing balances, source evidence, and links between statement and ledger entries. Store timing items and their later clearance. |
| `AllocationSet` / `AllocationLine` | Versioned interpretation of one transaction: signed amount, treatment, property, filing owner, optional tenant/deposit reference, evidence, and reviewer. Preserve superseded versions. |
| `MovementMatch` | Links opposite transfer or card-settlement legs, records the matched amount and reviewer, and leaves any unmatched remainder visible. |
| `CloseSnapshot` | Immutable report version containing scope, source and allocation versions, tax-line mapping version, totals, evidence references, and unresolved items. |

## Processing rules

1. **Reconcile by statement period.** Normalize bank and card statement signs to the account’s convention. Verify opening balance + signed statement activity = closing balance, match underlying entries, and explain ledger differences with itemized timing items. Equal net totals alone are insufficient: an omitted debit and credit can cancel. A later import into a reconciled period marks the live result for review.
2. **Allocate in integer cents.** An active allocation set must sum to its source row in the same currency; any remainder is an explicit `unresolved` line. For a mixed receipt, only the supported rent portion goes to rental income; the refundable portion increases the tenant’s deposit balance. Commit the entire replacement set atomically. Do not infer a split from memo text alone.
3. **Build a disjoint bridge.** Each allocation line belongs to exactly one bucket: candidate income/expense, balance-sheet or other excluded activity, or unresolved. Preserve signed inflows and outflows in each bucket so both sides tie to the gross ledger. A matched card settlement is excluded; the original purchase keeps its own treatment. A close can be shared as a draft with exceptions.
4. **Freeze the handoff.** Preview and export read the same snapshot ID. An edit creates a new live version; a revised export requires a new snapshot. Prior snapshots stay reproducible.

## MCP contract and rollout

Expose `get_close_status` and `preview_allocation` first. A preview returns the current revision and the proposed change in property totals and deposit balances. `apply_allocation` requires user confirmation, `finance:write`, workspace ownership checks, an expected revision, and an idempotency key. A stale revision returns a conflict without changing the books. Keep evidence links access-controlled. Add `preview_tax_close` and authenticated export by snapshot ID in the reporting release.

Backfill existing category/project labels as **unverified suggestions**. Run the new bridge alongside the existing accountant export before switching defaults. Release gates: test offsetting missing entries, a mixed rent/deposit receipt, a card purchase and settlement, concurrent split edits, and a download after a later book change. Gross totals must match the existing ledger; differences in *tax treatment* must be traceable to specific lines.
