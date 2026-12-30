# Bank-to-books R1 — Same-line split filtering, totals and saved views

**Implemented · 28 December 2026 · R1a `66e2e59`, R1b `b535d8d`** · [PRD §§2, 6](prd-bank-to-books.md) · [Increment 1 §5](sdd-bank-to-books.md) · [Status](../bank-to-books/STATUS.md)

R1a requires `categoryId` / `categoryGroupId` / `projectId` to match **one ledger line** (unsplit parent or one split row). Totals use matching lines by currency. §§1–6 record that slice; §7 extends it. Old line numbers refer to the design baseline.

## 1. Pre-implementation behaviour at `23acbdb`

| Area | Current behaviour | Evidence |
|---|---|---|
| Line definition | Unsplit → the parent row; split → one line per `TransactionSplit`, parent yields none. Split parents have `categoryId`/`category`/`projectId` cleared by the writer, so parent fields are never canonical for split rows. | `src/lib/ledger/ledger-lines.ts:88-122`; `src/lib/ledger/splits.ts:143-151`; `splits-service.ts:242-251` |
| `projectId` alone | Already line-aware: unsplit parent **or** `splits.some(...)`, owner-scoped, incl. the `unassigned` sentinel (`null` or owned `UNATTRIBUTED` project). | `src/lib/transaction-project-scope.ts:12-20`; `query.ts:155` |
| `categoryId` | **Parent only** (`categoryId` scalar + `categoryRef.id`). Split lines never match; since split parents are cleared, any split transaction is invisible to a category filter. Pinned by test "parent-basis … deferred to R1a". | `src/lib/transactions/query.ts:178-197`; `query.test.ts:119-122` |
| `categoryGroupId` | **Parent only** via `categoryRef.groupId`. Also absent from SSR params and URL sync: a `?categoryGroupId=` deep link is silently ignored on first render and dropped on refresh. | `query.ts:178-186`; `src/app/transactions/page.tsx:41-50,99-105`; `use-transaction-data.ts:161-175` |
| Combined filters | A cleared parent misses valid combinations. A stale parent can falsely satisfy the category while a child satisfies project. Two independent `some` clauses would also be wrong. | `query.ts:155,188-197` |
| Totals under a line filter | **Suppressed entirely** in API meta, SSR props and UI (honest, but PRD's €30 is unachievable). Non-line totals are correct parent-basis full-set sums via DB `groupBy`. | `query.ts:107-111,264-284`; `route.ts:131-136`; `page.tsx:164-166`; `use-transaction-data.ts:291-299`; `transaction-table.tsx:325-328` |
| `LedgerLine` type | Carries `categoryId`, `workspaceId` (= project), `amountCents`, `accountId`; **no currency, no category group**. Consumers supply currency from the account separately. | `ledger-lines.ts:22-36`; `domain/currency-summary.ts:13,18-21` |
| Schema support | `TransactionSplit{userId, amount, categoryId, projectId}` with `[userId,projectId]` / `[userId,categoryId]` indexes; currency lives only on `Account.currency`; group via `Category.groupId`. **No migration needed.** | `prisma/schema.prisma:32,104-105,183-199` |
| MCP / agent lists | Separate, documented parent-level semantics — explicitly **out of scope** (§5). | `src/lib/mcp/finance-tools.ts:168,481` |

## 2. ASCII before / after

Fixture: bank entry **−€100.00** split into L1 **−€30** (cat X ∈ group GX, project A) and L2 **−€70** (cat Y ∈ group GY, project B). Parent fields cleared.

```text
BEFORE (HEAD)                          AFTER (R1a)
filter: categoryId=X                   filter: categoryId=X
  parent.categoryId = X ?               unsplit?  parent line matches X?
    split parent: null  -> NO MATCH       split?    SOME split line matches X?
  totals: hidden ("avoid counting        totals: EUR -30.00 (1 matching line)
           unallocated split portions")   GBP/USD buckets separate, full set

filter: categoryId=X + projectId=A     filter: categoryId=X + projectId=A
  cleared parent.cat fails X             ONE line must satisfy X AND A
  even though L1 qualifies               L1 (-30, X, A)      -> MATCH, -30.00
                                         L2 (-70, Y, B)      -> no
                                         split row1 (X,B) + row2 (Y,A) -> NO match
```

## 3. Design (minimal, zero migration, web list only)

**D1 — One line predicate, applied in one clause.** In `src/lib/transactions/query.ts`, when any of `projectId` / `categoryId` / `categoryGroupId` is present, replace the separate parent clauses (`query.ts:155,196-197`) and the standalone `transactionProjectScope` call with a single clause:

```text
OR [
  { splits: { none: {} },  <parent-line predicates> },
  { splits: { some: { userId, <split-line predicates> } } }
]
```

- Parent-line predicates mirror today's owner scoping: `categoryRef.is {userId, id?, groupId?}`, `project.is {id, userId}` — plus the `unassigned` sentinel exactly as `transactionProjectScope` defines it today (physically `null`, or owned `UNATTRIBUTED`; foreign `UNATTRIBUTED` never counts).
- Split-line predicates are the same shape on `TransactionSplit`: `userId`, `categoryId` + `category.is {userId, id?, groupId?}`, `project.is {id, userId}` (same `unassigned` sentinel per line). `categoryId`+`categoryGroupId` stay one intersection on the *same* category.
- Generalise `transaction-project-scope.ts` into a line-predicate builder (its only caller is `query.ts:155`); keep the sentinel/owner rules bit-for-bit.
- Transaction-level filters (account, accountName, dates, description, notes, payeeName, search, amount bounds) stay on the parent row, AND-ed outside the clause — unchanged.
- Fail-closed behaviour unchanged: empty/repeated/conflicting params → 400 / `FilterAlert`, never an unfiltered list (`query.ts:115-142`, `route.ts:92-104`, `project-fields.ts:18-34`).
- Parent fields of a split row are ignored even if legacy rows carry stale values — this mirrors `ledger-lines.ts` (parent yields no line) and the writer's clear-on-split (§1).

**D2 — Line-level totals, same predicate, DB-aggregated.** In `query.ts`, add `loadLineTotalsByCurrency(db, userId, baseWhere, linePredicates)` beside the untouched `loadTotalsByCurrency`:

1. In a consistent read snapshot, group matching **parents** by account for distinct entry counts. Resolve owned account currencies including archived accounts. Missing/blank currency or inconsistent ownership makes totals unavailable, never a partial sum.
2. Unsplit branch: `transaction.groupBy(by accountId)` over `baseWhere AND splits.none AND <parent-line predicates>` — `_sum.amount`, `_count._all`.
3. Split branch: one `transactionSplit.aggregate` per distinct currency over `{ userId, <split-line predicates>, transaction: <baseWhere AND accounts for currency> }`. Sum signed amounts and count matching lines. Bound account-ID chunks; never materialize an unbounded list of transaction IDs or query per entry. Include parent page, count and totals in the same snapshot.
4. Merge per currency with `src/lib/money.ts`, normalize trim+upper, sort by currency. Benchmark many accounts and 50k parents; reject page-dependent sums. No change to `ledger-lines.ts`.

**D3 — Wire + UI.** `route.ts:131-136` and `page.tsx:164-166` always load totals (parent-basis when no line filter, line-basis otherwise) — `meta.totalsByCurrency` / `initialTotalsByCurrency` present in both cases (`[]` when nothing matches). `use-transaction-data.ts:291-299` drops the line-filter suppression but keeps the existing totals-key invalidation (stale/mismatched totals hidden after mutation or failed refresh). `transaction-table.tsx:325-335` labels line-basis totals `"Observed net activity (N matching lines): −€30.00"` via the existing formatter (`:49-61`), never "Balance". Add `categoryGroupId` to SSR params/`initialFilters` (`page.tsx`), URL sync (`use-transaction-data.ts:161-175`) and the `/transactions` returnTo allowlist (`src/lib/safe-return-to.ts:1`) so group filters survive reload like the other line filters.

**D4 — Count semantics.** Keep `entryCount` as distinct bank entries per currency and `meta.total` as matching parents across currencies. Add `lineCount` only for line-filter totals. A matching split parent appears once; show “−€30 matching of −€100 bank entry” on the row using matching portions from the same predicate. Editing/selection still targets the full entry. Never show a partial amount as the bank amount.

## 4. Files touched / untouched

| Touch | Why |
|---|---|
| `src/lib/transactions/query.ts` | Same-line clause (D1); `loadLineTotalsByCurrency` (D2); drop parent-only category clauses |
| `src/lib/transaction-project-scope.ts` | Generalise project scope → per-line predicates |
| `src/app/api/transactions/route.ts` | Always return totals (§D3) |
| `src/app/transactions/page.tsx` | `categoryGroupId` SSR param; always seed totals |
| `src/components/transactions/hooks/use-transaction-data.ts` | Remove suppression; group URL sync |
| `src/components/transactions/transaction-table.tsx` | Line-basis totals label |
| `src/lib/safe-return-to.ts` | Allow `categoryGroupId` on `/transactions` |
| Tests: `query.test.ts`, `route.test.ts`, `transaction-table.browser.test.tsx`, `safe-return-to.test.ts`, + disposable-Postgres suite (real Prisma `where`/`groupBy` semantics; pattern of `vitest.splits-postgres.config.ts`) | §6 |

Untouched: `prisma/schema.prisma` (no migration), `src/lib/ledger/ledger-lines.ts`, MCP `list_transactions` and agent tools (own builders, documented parent semantics), search text branches, saved-view anything (no persistence, names, or roll-forward).

## 5. Approval boundaries

**R1a decisions at implementation** (B1–B4 here are local to this slice, not bank-access IDs).

| # | Decision |
|---|---|
| B1 | `amountMin`/`amountMax` stay **parent-bank-amount** filters (they select bank entries; line filters then select portions). Alternative — amount bounds apply to the line amount when a line filter is active — is a larger semantic change; not proposed. |
| B2 | Preserve entry counts; add matching line counts and show each matching portion alongside its parent amount. |
| B3 | Visible behaviour change: existing `?categoryId=` deep links now also match split lines, counts/totals change, and totals appear where they were hidden. This is the intended fix, but it is a release-note-worthy change, not a silent patch. |
| B4 | `categoryGroupId` becomes a first-class SSR/URL filter (today API-only, silently dropped by SSR). |

**Hard boundaries:** no saved views, MCP/agent semantics change, `LedgerLine` shape change, migration, raw SQL or split-write changes. **Rollback:** revert the code commit — totals are ephemeral response meta, nothing stored, no snapshots or issued statements affected.

## 6. Adversarial acceptance matrix

Fixture (EUR unless noted): T1 unsplit −100 (X∈GX, A) · T2 split −30 (X, A) / −70 (Y∈GY, B), parent cleared · T3 split −20 (X, B) / −30 (Y, A) · T4 split −10 (X, B) / −50 (Y, A) · T5 unsplit +200 USD archived (Y, B) · T6 split −40 GBP (X, A) / −5 GBP (Y, B) · T7 unsplit −5 (Z∈GX, B) · T8 unsplit −15 (X, project `null`) · T9 split −15 (X, `null`) / −10 (Y, A) · T10 unsplit −15 (X, owned `UNATTRIBUTED`) · T11 split with **stale parent** (X, A) but two −5 lines (Y, B) · T12 split −10/−10 both (X, B). Test invalid/foreign fixtures separately.

| # | Case | Pass condition |
|---|---|---|
| 1 | `categoryId=X` | Rows T1,T2,T3,T4,T6,T8,T9,T10,T12 (T11 excluded — parent ignored). Totals EUR −100−30−20−10−15−15−15−20 = **−225.00** over 9 matching lines, GBP −40.00 over 1; currencies never summed together. |
| 2 | `projectId=A` | Rows T1,T2,T3,T4,T6,T9 (T9 via its Y/A line). EUR −100−30−30−50−10 = **−220.00**. |
| 3 | `categoryId=X` + `projectId=A` (same line) | Rows T1,T2,T6 only. T3/T4 excluded (X and A on different lines — the cross-line trap). EUR **−130.00** (2 lines), GBP **−40.00** (1 line). PRD €30 check: T2 contributes exactly −30.00. |
| 4 | `categoryGroupId=GX` | Matches Z-line T7 too: EUR = case 1 − 5.00 = −230.00. Proves group ≠ category. |
| 5 | `categoryId=X` + `categoryGroupId=GY` (X∉GY) | 0 rows; `totalsByCurrency: []` present, UI shows no figure. |
| 6 | `projectId=unassigned` + `categoryId=X` | Rows T8, T9 (only its first line counts), T10. EUR −45.00, 3 lines. Foreign `UNATTRIBUTED` project row never matches. |
| 7 | Foreign ids (category/project/group/split `userId`) | 0 rows, empty totals, no foreign names leaked (existing redaction untouched). |
| 8 | Stale-parent T11 | Matches neither `categoryId=X` nor `projectId=A`; €0 contribution. |
| 9 | Pagination | 201 matching transactions (incl. T12-style double-matching split): `meta.total` counts transactions, totals identical on page 1 and page 2, line count may exceed row count — UI never conflates them. |
| 10 | Mixed signs | Split lines +30 / −10 under one filter → net +20.00, 2 lines (signed sum, no abs). |
| 11 | `amountMin/Max` (B1) | `categoryId=X` + `amountMax=-90`: T1 and T2 qualify (−100 each); contributions −100 and −30 give −130. T3 excluded. |
| 12 | Combined transaction filters | `categoryId=X` + date range excluding T2's date → T2 lines contribute €0. `search` still parent-level (documented limitation, unchanged). |
| 13 | Fail-closed params | `?categoryId=`, repeated `categoryId`, conflicting `projectId`/`workspaceId`, repeated `categoryGroupId` → 400 (API) / `FilterAlert` (SSR); totals from a previous filter never shown (totals-key invalidation). |
| 14 | SSR/API parity + deep link | `?categoryGroupId=GX` SSR first render equals API fetch (rows, order, totals). Before R1a SSR silently ignores GX — regression-pinned. |
| 15 | `returnTo` round-trip | `/transactions?categoryGroupId=GX&…` accepted by `safeReturnTo`; traversal/encoded variants still rejected (existing tests + new key). |
| 16 | Mutation staleness | Split line recategorised in a second tab → refetch updates totals; failed refresh hides totals rather than showing stale figures. |
| 17 | Split & unsplit promotion | T12 before promotion: 1 entry, 2 lines, −20. After promotion to X/B: 1 entry, 1 line, −20. |
| 18 | No-filter regression | Totals/counts bit-identical to HEAD for split entries (counted once at parent amount) — existing `query.test.ts:242-248`, `route.test.ts:330-355` stay green. |

**Verification:** replace parent-only and omitted-total test expectations; browser-test labels and stale state. Execute the real predicates and aggregates against disposable Postgres with §6 fixtures, including a concurrent split edit. Run normal CI including SQL validation, capability and naming checks.

## 7. R1b — saved transaction views

- Store at most 20 named views per owner in `UserPreference.data.transactionViews`. Save or remove through `/api/preferences`; validate the whole list, unique IDs and case-insensitive names, and owner scope on save. A failed save is not success.
- Capture nonempty URL-backed account, project (including `unassigned`), category, category group and date filters. Exclude text search and local column filters. Choose a rolling preset **or** fixed calendar bounds. “Last month” rolls across January; “November 2026” remains fixed.
- Applying replaces the filter set. Validate all referenced IDs before applying; a missing account, project, category or group blocks the view rather than widening it. Archived owned history remains eligible. Recompute R1a totals across the full result, not the page.
- See [view model](../../src/lib/transactions/saved-views.ts), [date and scope cases](../../src/lib/transactions/saved-views.test.ts), [apply and persistence cases](../../src/components/transactions/hooks/use-saved-views.test.ts) and [line filter cases](../../src/lib/transactions/query.test.ts).

MCP filter alignment, core ledger shape changes, split-category text search, transfer review and merchant rules were not delivered by R1.
