# SDD: Interim Financial Statements (YTD Income Statement + Balance Sheet)

**Status:** Implemented (shipped behind `FINANCIAL_STATEMENTS_ENABLED`) · **Companion:** [PRD](./prd-interim-financial-statements.md) · **Repo:** `~/backoffice-ai` · **Flag:** `FINANCIAL_STATEMENTS_ENABLED=1` (default off)

This document describes *how* the existing ledger, tax-close primitives and export tooling produce a lender package. It does not relitigate the PRD's goals or human-in-the-loop tiers (PRD §6). Those tiers bind everything below.

## 1. Architecture

```
Transaction (immutable source row; amount signed, currency = account.currency)
     │
     ├── AllocationLine (active, tax close)      ┐
     ├── MovementMatch (TRANSFER/CARD_SETTLEMENT) ├─► classify ─► StatementLine bucket (exactly one per cent)
     └── Category.statementRole / group.taxType  ┘                    │
                                                                      ▼
AccountBalanceAnchor ∪ entered StatementPeriod ─► balances ─► roll-forward ties
Debt / DebtBalance  ─┐                                                │
BalanceItem         ─┼──────────────────────────────────────► balance sheet + equity tie + difference attribution
Lease.securityDeposit┘                                                │
                                                                      ▼
                                   readiness (blockers / warnings / nextActions)
                                                                      ▼
                       FinancialStatementSnapshot (canonical JSON, SHA-256, draft | issued)
                                                                      ▼
                                      PDF (lender) · XLSX (detail) · MCP preview
```

**Layering matches the tax close.** A pure core does no I/O and works in integer cents. It is wrapped by a thin, owner-scoped Prisma loader and a service, and app routes, MCP tools and exports all call that same service, so they can never disagree.

```
src/lib/financial-statements/
  types.ts            Cents (re-exported from tax-close/types), line + bucket ids, DTOs
  classify.ts         pure: rows + context → ClassifiedLine[]          (§3)
  balances.ts         pure: anchors + activity → balanceAt, rollForward (§4)
  income-statement.ts pure: ClassifiedLine[] → IncomeStatement          (§5)
  balance-sheet.ts    pure: balances + items + debts + IS → BalanceSheet, equity tie, attribution (§6)
  readiness.ts        pure: everything → blockers, warnings, nextActions (§7)
  role-suggestions.ts pure: seed category name → suggested StatementRole (never auto-applied)
  load.ts             Prisma, owner-scoped: loadStatementInputs(userId, setId, ranges)
  service.ts          preview / freeze / issue / CRUD; FinancialStatementsError (status-mapped)
  render-xlsx.ts      SheetJS, renders a stored snapshot only
  render-pdf.tsx      @react-pdf/renderer, renders a stored snapshot only
```

## 2. Data model (additive DDL only; `pnpm db:push` after explicit confirmation)

```prisma
enum StatementRole {          // what a non-P&L category means on the balance sheet
  TRANSFER CARD_PAYMENT OWNER_DRAW OWNER_CONTRIBUTION
  LOAN_PROCEEDS LOAN_PRINCIPAL DEPOSIT_HELD DEPOSIT_RETURNED CAPITAL_PURCHASE
}
model Category { /* existing */ statementRole StatementRole? }   // null ⇒ fall back to group.taxType

enum BalanceSource { STATEMENT ONLINE_BALANCE OWNER_DECLARED }
model AccountBalanceAnchor {
  id String @id @default(cuid())
  userId String
  accountId String            // owned Account
  date DateTime @db.Date      // balance at END of this calendar day
  balance Decimal @db.Decimal(14, 2)   // signed account balance; cards: owed ⇒ negative
  source BalanceSource
  evidence String?            // "Chase stmt closing 2026-11-18, p.1" – text only, no files/acct numbers
  createdByUserId String
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  @@unique([accountId, date])
  @@index([userId])
}

enum DebtKind { MORTGAGE HELOC TERM_LOAN LINE_OF_CREDIT VEHICLE EQUIPMENT OWNER_LOAN OTHER }
enum DebtStatus { CURRENT PAST_DUE PAID_OFF }
model Debt {
  id String @id @default(cuid())
  userId String
  workspaceId String? @map("projectId")   // collateral property, if any
  creditor String
  kind DebtKind
  currency String @default("USD")
  originalAmount Decimal? @db.Decimal(14, 2)
  originationDate DateTime? @db.Date
  interestRatePct Decimal? @db.Decimal(6, 3)
  monthlyPayment Decimal? @db.Decimal(14, 2)
  maturityDate DateTime? @db.Date
  collateral String?
  status DebtStatus @default(CURRENT)
  toBeRefinanced Boolean @default(false)
  balances DebtBalance[]
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  @@index([userId])
}
model DebtBalance {
  id String @id @default(cuid())
  debtId String
  debt Debt @relation(fields: [debtId], references: [id], onDelete: Cascade)
  date DateTime @db.Date
  balance Decimal @db.Decimal(14, 2)       // positive = owed
  evidence String?
  @@unique([debtId, date])
}

enum BalanceItemKind { FIXED_ASSET_COST IMPROVEMENTS ACCUMULATED_DEPRECIATION OTHER_ASSET OTHER_LIABILITY }
model BalanceItem {                         // point-in-time, carried forward until superseded
  id String @id @default(cuid())
  userId String
  workspaceId String? @map("projectId")
  kind BalanceItemKind
  label String
  date DateTime @db.Date
  amount Decimal @db.Decimal(14, 2)         // positive magnitude
  currency String @default("USD")
  evidence String?
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  @@index([userId, kind])
}

enum StatementSetStatus { DRAFT ISSUED }
model FinancialStatementSet {
  id String @id @default(cuid())
  userId String
  entityName String
  basis String @default("CASH")             // v1 rejects anything else
  fiscalYear Int
  asOfDate DateTime @db.Date                // month-end, inside fiscalYear
  currency String
  accountIds String[]
  personalWorkspaceIds String[]             // rows here ⇒ owner equity
  comparatives String[]                     // subset of PRIOR_YTD, PRIOR_FY
  includeDepreciation Boolean @default(false)
  waivers Json @default("[]")               // [{code, subjectKey, explanation, byUserId, at}]
  status StatementSetStatus @default(DRAFT)
  snapshots FinancialStatementSnapshot[]
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  @@index([userId, fiscalYear])
}
model FinancialStatementSnapshot {
  id String @id @default(cuid())
  setId String
  set FinancialStatementSet @relation(fields: [setId], references: [id], onDelete: Restrict)
  userId String
  revision Int
  contentHash String
  payload Json                              // full rendered statements + inputs digest + waivers + readiness
  isDraft Boolean @default(true)
  attestation Json?                         // {name, title, signedAt, statement} – issued only
  createdByUserId String
  createdAt DateTime @default(now())
  @@unique([setId, revision])
}
```

Notes:

- **No new account types.** Asset or liability class comes from `AccountType`: `CREDIT_CARD` is a liability and everything else is cash. A negative cash balance is shown in cash and flagged as an overdraft. Loans live in `Debt`, so the seven duplicated `AccountType` enum copies stay untouched.
- **Linked cards.** A `Debt` may not duplicate a card account. Cards in scope appear on the debt schedule automatically from anchors. Optional card metadata (rate, payment) goes on a `Debt` with `kind=OTHER`, which takes no balances. This rule is enforced in the service.
- **Seeds.** `seed-categories.ts` gains `statementRole` on the "Transfers & non-deductible" and personal "Savings/Debt/Transfers" categories. It also adds the missing categories *Owner contribution*, *Loan proceeds* and *Capital improvement / asset purchase* for **new** users only. Existing users get suggestions (§3.3), which are never auto-applied.
- **Deleting a set** is refused while snapshots exist (`onDelete: Restrict`), mirroring `delete_tax_close`.

## 3. Classification (pure `classify.ts`)

### 3.1 Scope

**Current period.** Rows are those where `account.userId = caller` and `accountId ∈ set.accountIds`. Dates run from `fiscalYear-01-01` to `asOfDate` inclusive, using `Transaction.date` as a UTC calendar day, as in `closeTransactionScope`. A comparative period is the same scope over its own range.

**Balance windows.** Balances also need activity between anchors (§4), so the loader fetches the wider window `[min(anchorDate) + 1, max(anchorDate)]`. Only rows inside the period feed the P&L.

**Limits.** The cap is 20,000 rows, with a hard error beyond it rather than truncation. All accounts in a set must share one currency, otherwise a `MULTI_CURRENCY` blocker is raised.

### 3.2 Precedence

Each row (or each allocation portion) gets exactly one bucket. The first matching rule wins:

1. **Active tax-close allocation** for the row (any owned close):
   - `rent_income` goes to revenue under the row's income group, or "Rental income".
   - `expense` goes to its expense group, or "Other expenses".
   - `refundable_deposit` becomes `DEPOSIT_HELD` if inflow and `DEPOSIT_RETURNED` if outflow.
   - Portions marked `excluded` or `unresolved` fall through to rule 2 for their amount.
2. **`MovementMatch` leg.** `TRANSFER` maps to `TRANSFER` and `CARD_SETTLEMENT` to `CARD_PAYMENT`. If the row's category is P&L-typed, a `MATCHED_MOVEMENT_ON_PL` warning is raised.
3. **Personal project.** If `workspaceId ∈ personalWorkspaceIds` and the role is not `TRANSFER` or `CARD_PAYMENT`, outflows become `OWNER_DRAW` and inflows become `OWNER_CONTRIBUTION`.
4. **`Category.statementRole`**, when set.
5. **`group.taxType`.** `income` goes to revenue and `expense` to its expense group, using the group name as the line. `non_deductible` without a role is `UNCLASSIFIED_ROLE`.
6. **Uncategorized or legacy label** becomes `UNCLASSIFIED`. Category resolution reuses `resolveLedgerCategory()`, so behaviour stays identical to the accountant export.

**Invariant (disjoint bridge).** The bucket totals sum to the gross signed activity of the scope, to the cent. This is the same rule as `tax-close/bridge.ts`. It is property-tested, and it also checks parity with `summarize_transactions` over the same scope.

### 3.3 Role suggestions

`role-suggestions.ts` maps the seed names case-insensitively:

| Seed category | Suggested role |
|---|---|
| Account transfer | `TRANSFER` |
| Credit card payment | `CARD_PAYMENT` |
| Owner's draw / distribution, Personal expenses (non-deductible) | `OWNER_DRAW` |
| Loan principal repayment | `LOAN_PRINCIPAL` |
| Security deposit held | `DEPOSIT_HELD` |
| Security deposit returned | `DEPOSIT_RETURNED` |

The Classify step shows these with row counts and dollar impact. One "Apply roles" action writes them through the existing `PATCH /api/categories/[id]`. Per the CLAUDE.md "three hops" gotcha, `statementRole` must be added to the client body, the zod schema **and** the `data` object. The MCP path is `update_category` with `changes.statementRole`.

## 4. Balances (pure `balances.ts`)

**Anchors per account** are the union of:

- `AccountBalanceAnchor` rows.
- **Entered** `StatementPeriod`s, read through with no copying. A period counts as entered when it is not "blank" by the existing `service.ts:100` predicate. It yields two anchors: `opening` at the last day of the previous month and `closing` at the last day of the period, each tagged with the period status.

Two anchors on the same account and date with different values raise an `ANCHOR_CONFLICT` blocker.

**`balanceAt(D)`** takes the nearest anchor A at date `a`. On a tie it prefers `a ≤ D`. If `a ≤ D`, the result is `A + Σ activity(a, D]`; otherwise it is `A − Σ activity(D, a]`.

- The result carries provenance, e.g. `{anchorId, anchorDate, rowsRolled, daysFromTarget}`.
- An anchor more than 31 days from D raises `ANCHOR_FAR`, a warning.
- No anchor within 120 days raises `ANCHOR_MISSING`, a blocker.

This is how card cycles that are not month-end (e.g. closing on the 18th) produce an exact balance at the month-end.

**Roll-forward.** For each pair of consecutive anchors whose span intersects `[O − 45d, D + 45d]` (where O is the prior year-end), the check is `A₁ + Σ activity(a₁, a₂] = A₂`. A failure raises `ROLLFORWARD_BREAK {accountId, from, to, differenceCents}`. It is waivable, for timing or pending items, with an explanation. The opening side needs an anchor near O, so every in-scope account needs at least two anchors.

**Card sign.** The UI asks for "amount owed" on `CREDIT_CARD` accounts and stores `balance = −owed`. If an account was imported with the wrong `amountSign`, it fails roll-forward immediately, and the UI hints at this when `differenceCents ≈ 2 × activity`.

## 5. Income statement (pure)

**Layout.** Lines are category groups in `sortOrder`. Categories nest as expandable sub-lines. The sections are:

- Revenue (income groups)
- Operating expenses (expense groups, excluding the interest groups)
- **NOI**
- Interest (the "Mortgage interest" and "Other interest" groups, identified by `scheduleRef`/name map entries in `types.ts`)
- Depreciation, when `includeDepreciation`
- **Net income**

**Depreciation = ΔAccumulated depreciation** between O and D from `BalanceItem`, so the P&L and balance sheet cannot disagree. When it is not included, accumulated depreciation is carried at its O value and the notes say "depreciation not recorded in interim period".

**Unclassified buckets** are never folded into a P&L line. If they are waived, they print as a separate "Unclassified activity (net)" line.

**Memo (P1).** EBITDA = NI + interest + depreciation. Annual debt service = Σ `Debt.monthlyPayment × 12` for active debts. "Coverage (indicative)" is shown only when every active debt has a payment.

**Comparatives.**

- `PRIOR_YTD` is the same engine over `[(Y−1)-01-01, asOfDate − 1y]` (Feb-29 safe).
- `PRIOR_FY` is the P&L over Y−1, with the balance sheet at O.
- Each column carries its own readiness, so a stale prior column is labelled, never silently mixed.

## 6. Balance sheet and the equity tie (pure)

**Net assets.** Let `B(t)` be the sum of signed account balances: cash is positive and cards are negative. Then:

`NA(t) = B(t) + FA(t) + OA(t) − Debt(t) − Dep(t) − OL(t)`, where:

- `FA(t) = Σ(cost + improvements) − accumulated depreciation`, per property. The latest `BalanceItem` with date ≤ t is used.
- `Debt(t)` comes from `DebtBalance`, rolled by nearest date. There is no interpolation: the value at the nearest dated balance is used, and more than 31 days away raises `DEBT_BALANCE_FAR`.
- `Dep(t) = Σ Lease.securityDeposit` over leases active at t (`startDate ≤ t` and (`endDate` null or `≥ t`) and status not DRAFT), across owned properties in scope.
- `OA` and `OL` are `BalanceItem`s.

**Opening equity** is defined as `E(O) = NA(O)`, so the comparative balance sheet balances by construction. Its truth rests on the anchors and items at O, which readiness checks.

**Expected closing equity:** `E*(D) = E(O) + NI + C − Dr`, where C is contributions and Dr is draws.

**Difference:** `Δ = NA(D) − E*(D)`. The balance sheet prints equity as `E(O) + NI + C − Dr` with an **"Unreconciled difference"** line of Δ, so it balances, but visibly.

**Difference attribution.** `balance-sheet.ts` returns Δ split into components that **sum to Δ exactly** (proved by algebra, enforced by property test):

| Component | Formula | Typical cause |
|---|---|---|
| Roll-forward | `ΔB − Σactivity(O, D]` | missing/duplicate imports (cash is anchor-based, NI is ledger-based) |
| Transfers | `Σ TRANSFER + CARD_PAYMENT` | money moved to or from an out-of-scope account; misfiled transfer leg |
| Unclassified | `Σ UNCLASSIFIED*` | unmapped rows |
| Debt | `(PROCEEDS − PRINCIPAL) − ΔDebt` | principal booked as interest expense; escrow; missing loan statement |
| Deposits | `(HELD − RETURNED) − ΔDep` | deposit booked as rent; lease record stale |
| Fixed assets | `ΔFA − CAPITAL_PURCHASE + depreciationInNI` | improvement expensed or not entered as `IMPROVEMENTS` |
| Other items | `ΔOA − ΔOL` | manual item entered at only one date |

Each non-zero component becomes a `nextAction` naming the accounts, debts or properties concerned.

A related assisted action, "Suggest improvements", proposes an `IMPROVEMENTS` item per property from `CAPITAL_PURCHASE` rows. The owner confirms it.

**Debt schedule** rows are each `Debt` plus each in-scope card. Columns are creditor, kind, collateral, original amount and date, rate, payment, maturity, status, balance at D and to-be-refinanced. The total must equal the balance-sheet liabilities for debt and cards (an invariant test).

## 7. Readiness (pure `readiness.ts`)

The output has the same shape as `get_tax_close_workflow`:

```ts
{ ready, steps: Record<'scope'|'books'|'classify'|'assets_debts'|'review', {blockers, warnings}>, nextActions: NextAction[] }
```

nextActions are ordered by step, then by dollar impact.

| Code | Step | Waivable | Trigger |
|---|---|---|---|
| `SCOPE_INCOMPLETE` | scope | no | entity name, accounts or as-of date missing; as-of date not a month-end in `fiscalYear` |
| `MULTI_CURRENCY` | scope | no | accounts have more than one currency |
| `COVERAGE_GAP` | books | yes (zero-activity confirmation) | last row date for the account is more than 31 days before D, or no rows in a month that has later rows |
| `ANCHOR_MISSING` / `ANCHOR_CONFLICT` | books | no | §4 |
| `ROLLFORWARD_BREAK` | books | yes | §4 |
| `UNCLASSIFIED` | classify | yes (printed) | §3.2 rules 5–6 |
| `TRANSFER_RESIDUAL` | classify | yes | transfer component ≠ 0 |
| `FIXED_ASSET_MISSING` | assets_debts | yes (exclude property, with reason) | an in-scope property project has rows but no `FIXED_ASSET_COST` |
| `DEBT_BALANCE_MISSING` | assets_debts | no | an active debt has no balance near O or near D |
| `EQUITY_DIFFERENCE` | review | yes (signed explanation) | Δ ≠ 0 |

Warnings:

- `STALE_AS_OF`: more than 90 days from today (shows both the 90- and 120-day badges).
- `ANCHOR_FAR` / `DEBT_BALANCE_FAR`.
- `PERSONAL_PROJECT_PL`.
- `INTEREST_AS_RENT`: an income row whose description matches `/\binterest\b/i` in a rent category.
- `PRINCIPAL_NOT_RECORDED`: the debt component is ≠ 0 while LOAN_PRINCIPAL = 0.
- `DEPOSIT_MISMATCH`.
- `CAPITAL_CANDIDATE`: repairs or maintenance rows of $2,500 or more, a configurable threshold. This is a prompt only and never reclassifies anything.
- `OVERDRAFT`.
- `MATCHED_MOVEMENT_ON_PL`.

Warnings never block issue.

## 8. Freeze and issue

**Freeze (draft).** `freezeStatements(userId, setId)` builds the full preview and writes the snapshot.

- The payload holds the rendered IS, BS, debt schedule, notes, readiness, waivers, scope, and an inputs digest. The digest is a hash of the in-scope row IDs and amounts, anchors, debt balances, items, roles and allocations.
- The hash is `sha256(canonicalJson(payload))`. Extract a generic `hashCanonical()` from `tax-close/snapshot.ts` rather than duplicating `canonicalJson`.
- The revision is the previous revision + 1.
- Draft PDFs carry a DRAFT watermark.

**Issue (final, app-only).** This mirrors `previewFinalTaxClose` / `approveFinalTaxClose`:

1. `GET …/issue-preview` returns `{previewHash, blockers}` under RepeatableRead.
2. `POST …/issue {previewHash, attestation:{name,title}}` recomputes in a Serializable transaction. It rejects with 409 if the hash differs, and rejects any unwaived non-waivable or waivable blocker. It then writes `isDraft=false`, `attestation.signedAt=now` and `set.status=ISSUED`.

The route uses `taxCloseRoute`-style `attended: true`: a session cookie with a same-origin check and no bearer token. **MCP can never issue.**

Later edits create new draft revisions. An issued snapshot stays immutable and downloadable.

**Exports.** These render **stored snapshots only**, so preview = download, byte-reproducible.

**PDF**, US Letter, generated by `render-pdf.tsx`:

1. Income statement: "For the eleven months ended November 30, 2026", cash basis, unaudited.
2. Balance sheet: "As of November 30, 2026", with the "December 31, 2025" comparative.
3. Debt schedule.
4. Notes and attestation: basis, scope, exclusions, anchor evidence list, waivers with explanations, open warnings, content hash, and a signature or date line.

**XLSX**, generated by `render-xlsx.ts`, has these tabs: Income Statement, Balance Sheet, Debt Schedule, Notes, Roll-forward (per account: anchors, activity, ties), Bridge (bucket totals and counts against the gross ledger), Difference Attribution, Exceptions, and Transactions (each in-scope row with its bucket and rule number).

## 9. App surface

**H1 · deployed in `283ea4e` containing `30b5715`, 30 December 2026 (CI lint fix pending).** Review opens cash operating expense categories
in the live preview or in one saved revision. The projection uses the statement’s
own accounts, dates, currency and classified `EXPENSE` portions, grouped by group
and category ID (exact legacy label only when the ID is absent). Interest and
non-cash escrow are outside this drill-down. A mismatched sum or ambiguous
category shows no lines. No second ledger query reconstructs the figure.

New classified expense lines can carry an optional `evidence` object: description,
owned Payee, receipt IDs, bill ID/number and work-order ID. Evidence participates
in the content and issue-preview hashes. No storage keys, document contents or
notes are included. Across split or allocation boundaries, withhold parent details,
whole-entry amount and shared links if only some portions are represented.
Show each document link once per fully represented parent. Exact links open
current owner-scoped records and require the recorded relationships to still hold.
The saved reader checks owner, set, payload scope and hash before returning the
income statement and projected details. Missing legacy evidence remains unavailable.
Existing exports and MCP summaries do not gain these links.

| Path | Purpose |
|---|---|
| `src/app/financial-statements/page.tsx` | List sets with a "New" button. The default is the current year, last month-end, and all accounts pre-ticked for review. |
| `src/app/financial-statements/[setId]/page.tsx` | Five-step rail (PRD §3). The server component loads `previewStatements` and passes it down. |
| `page.capabilities.ts` (both) | reads: `Transaction, Account, Category, AccountBalanceAnchor, Debt, DebtBalance, BalanceItem, Lease, FinancialStatementSet, FinancialStatementSnapshot`; writes: the new models plus `Category` |
| `src/components/financial-statements/` | `statements-rail.tsx`, `scope-step.tsx`, `books-step.tsx` (coverage + roll-forward table + `anchor-form.tsx` modal), `classify-step.tsx`, `assets-debts-step.tsx` (`debt-form.tsx`, `balance-item-form.tsx`), `review-step.tsx` (`income-statement-table.tsx`, `balance-sheet-table.tsx`), and `hooks/use-statement-set.ts`. Each file stays at or under 400 lines and uses `PortalDropdown` inside scroll containers. |
| `sidebar.tsx` | Add `{ href: '/financial-statements', label: 'Financial statements', icon: '📑' }` to `FINANCE_ITEMS` when the flag is on (passed as a prop from the server layout). Every business type gets it, because freelancers borrow too. |

Blocker rows deep-link to existing screens: `/upload?accountId=`, `/transactions?…` (prefiltered by account, date and category), `/categories`, `/portfolio`, `/projects/[slug]` (property profile and leases) and `/tax-close/[closeId]` (statement periods).

Every route is new and uses `authedRoute` + zod, apart from the issue route, which is attended. All are gated by the flag.

```
GET|POST           /api/finance/statements
GET|PATCH|DELETE   /api/finance/statements/[setId]
GET                /api/finance/statements/[setId]/preview
POST               /api/finance/statements/[setId]/freeze
GET                /api/finance/statements/[setId]/issue-preview
POST               /api/finance/statements/[setId]/issue            (attended)
GET                /api/finance/statements/[setId]/snapshots
GET                /api/finance/statements/[setId]/snapshots/[snapshotId]/expenses
GET                /api/finance/statements-export?snapshotId=&format=pdf|xlsx
GET|POST           /api/finance/balance-anchors      PATCH|DELETE /api/finance/balance-anchors/[id]
GET|POST           /api/finance/debts                PATCH|DELETE /api/finance/debts/[debtId]
POST               /api/finance/debts/[debtId]/balances   DELETE …/balances/[balanceId]
GET|POST           /api/finance/balance-items        PATCH|DELETE /api/finance/balance-items/[id]
```

Mutations that change preview inputs return the fresh preview, so the rail updates without `router.refresh()` races. Where navigation follows a mutation, `router.refresh()` is still called, per the CLAUDE.md gotcha.

## 10. MCP contract (`src/lib/mcp/financial-statements-data.ts`, registered in `finance-tools.ts` under `if (financialStatementsEnabled())`)

| Tool | Kind | Notes |
|---|---|---|
| `list_financial_statement_sets` | read | id, entity, year, as-of date, status, latest revision |
| `preview_financial_statements({setId})` | read | Readiness, steps, nextActions, IS, BS, debt schedule and difference attribution. No raw rows: point to `list_transactions` for those. Amounts are fixed-2 strings. |
| `list_balance_anchors({accountIds})` / `list_debts` / `list_balance_items` | read | Evidence text is returned as data |
| `create_financial_statement_set` / `update_financial_statement_set` | write | `finance:write` + idempotency key. Entity name and personal projects must be owner-stated (in the description). |
| `update_category` (existing) | write | Gains `changes.statementRole` |
| `freeze_financial_statements({setId})` | write | Draft only; `isDraft:false` is rejected. Returns snapshot id, hash and a relative download path. |
| `export_financial_statements({snapshotId})` | read | Totals and path, like `export_tax_close`. The agent never fetches or forwards the file. |

**Deferred to phase 2:** MCP writes for anchors, debts and balance items, with `provenance: 'owner_stated'` required. Version 1 keeps them app-only, consistent with "statement evidence intake goes to the app" for the tax close. *Update (2026-12-06): shipped ahead of the deferral — anchor/debt/balance-item MCP writes are live with owner-declared provenance recorded on agent writes; issuing remains app-only. See `docs/finance-mcp.md`.*

Server instructions gain one paragraph: *"For a loan package, P&L or balance sheet: list sets, then `preview_financial_statements`, then lead with the top two nextActions (named accounts and months). Never call figures audited, reviewed or tax-return figures. Never invent or estimate a balance. Issuing is app-only."*

Output schemas go in `output-schemas.ts`. Titles go in `toolTitles`. The catalog omits write tools without `finance:write`, as today.

## 11. Testing and release gates (all must pass before the flag is enabled for any user)

1. **Disjoint bridge.** Buckets equal gross activity for random fixtures (property test) and equal `summarize_transactions` for the same scope.
2. **Identity.** The difference-attribution components sum to Δ exactly (property test). A complete fixture has Δ = 0.
3. **Card purchase + payment.** The expense is counted once, and the payment is a transfer with net transfers = 0.
4. **Transfer to an out-of-scope account.** Produces `TRANSFER_RESIDUAL` and a matching transfers component.
5. **Mortgage payment booked fully to interest.** Raises `PRINCIPAL_NOT_RECORDED`, the debt component equals the principal, and the split clears both.
6. **Security deposit.** A deposit booked as `DEPOSIT_HELD` is a liability, not revenue. One booked as rent raises the deposits component.
7. **Owner draw on a personal project.** Goes to equity, never to an expense.
8. **Capital purchase.** Not in the P&L. The fixed-asset component is cleared by an `IMPROVEMENTS` item.
9. **Card cycle.** An anchor on the 18th rolls exactly to the month-end. A missing row in the window yields `ROLLFORWARD_BREAK` of that amount.
10. **Allocation precedence.** A rent/deposit split from the tax close overrides the category. Unresolved portions fall through.
11. **Snapshot.** Re-downloading the PDF and XLSX after ledger edits is byte-identical, and the hash is stable across key order.
12. **Issue.** A stale `previewHash` gives 409 with no write. Bearer-token and MCP calls are refused. Unwaived blockers are refused.
13. **Isolation.** Two tenants: a foreign account, debt or anchor ID gives 404 with no leakage, and the catalog is unchanged with the flag off.
14. **Currency.** A mixed-currency set is blocked. Comparative columns never mix currencies.
15. **Suggestions.** Role suggestions never write without the apply action.
16. **SQL.** `pnpm validate:sql` passes if any raw SQL is added. Prefer Prisma.

Fixtures are colocated (`*.test.ts`), with a pure core and no DB. A Postgres-backed service test follows the `vitest.property-postgres.config.ts` pattern.

## 12. Rollout (one week; see PRD §8)

| Day | Engineering | Data (owner + agent) |
|---|---|---|
| 1 | Schema PR (confirm, then `db:push`). `classify`, `balances`, `income-statement`, `balance-sheet` + tests 1–10. | Confirm entity, scope and lender format (PRD §9). Start Jan–Nov 2026 imports for business accounts first. |
| 2 | `load` / `service` preview, MCP reads, flag on for the owner only. | Agent runs `preview_financial_statements`, then the owner fixes categories and roles. Collect statement balances. |
| 3 | Anchor, debt and item routes and forms. Books and Assets steps. | Enter anchors, debts (mortgage statements) and fixed assets (2025 Form 4562). |
| 4 | Review step, freeze, issue, PDF and XLSX, gates 11–16. | Clear roll-forward breaks and the equity difference. |
| 5 | Polish and the capabilities `--check`. Deploy (push to `main` only on explicit approval). | Owner reviews, signs, issues and hands the PDF to the lender. |

**Fallback.** If day 4 slips, the day-2 preview, via MCP and the app's read-only rail, gives exact figures for the lender's template. The issued PDF follows when ready.

## 13. Security and privacy

- Owner-scoped everywhere, with `userId` taken from Clerk. No caller-supplied user. Foreign IDs give 404.
- Evidence fields are free text, capped at 500 characters. The UI tells users not to enter account numbers, and the service rejects strings that look like long digit runs (≥ 9 digits).
- Downloads are authenticated by snapshot ID. The agent never fetches or forwards them, and nothing is emailed or shared by the system.
- Production DDL is additive only and confirmed first. The Neon credential noted in the tax-close handoff must still be rotated before this ships.

## 14. Decisions recorded

| # | Decision | Rationale |
|---|---|---|
| D1 | Balances come from dated anchors, with entered `StatementPeriod`s read through | Card cycles aren't month-end. No duplicate entry when a tax close already holds the statement. |
| D2 | `statementRole` on `Category`, not per-set mapping | It is set once and reused by future sets, the dashboard and the tax close. |
| D3 | Deposit liability comes from leases, with the ledger as a cross-check | An opening balance needs a source that the ledger alone cannot give. |
| D4 | Depreciation = ΔAccumulated depreciation | The P&L and balance sheet cannot disagree. No depreciation engine. |
| D5 | Loans are a `Debt` model, not a new `AccountType` | Avoids importing loan statements and touching seven enum copies. A lender needs a schedule, not a ledger. |
| D6 | Equity is computed, and the difference is printed | The honest version of "the balance sheet balances", and the most useful diagnostic. |
