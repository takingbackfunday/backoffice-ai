# SDD: Bank-to-books — H2a (accountant export safeguards)

**Implemented H2a-1 and H2a-2 · 28 December 2026 · `d0f09c6`**
Based on [PRD §7, H2](prd-bank-to-books.md) and [Increment 1](sdd-bank-to-books.md).
§2 and line references describe the pre-change `23acbdb` baseline. Use the
[current reader](../../src/lib/mcp/finance-report.ts), [disclosure tests](../../src/lib/mcp/finance-report.test.ts)
and [status](../bank-to-books/STATUS.md). No external sharing or further work is authorised here.

## 1. Scope

Two independently reviewed safeguards share one implementation commit. **H2a-1** corrects
parent evidence in the existing workbook. **H2a-2** adds an optional business
scope. Neither is a versioned handoff; previews and downloads still read live
data. H2b must address reviewed versions before claiming reproducibility.

```text
One debit, two receipts       £70 business + £30 personal
Before, all lines             receipt column: 2 + 2 = 4
After, all lines              receipt column: 2 + blank = 2 (bank entry)
After, business only          £70 expense | shared details withheld
                              no parent total, personal amount or receipt count
Owner preview only            flag unassigned amounts separately by currency
```

The owner chooses a scope once. No line-by-line confirmation. A single
excluded line can be reconstructed from a “personal total”, so that total
must not go into the workbook, including Coverage. No shared document,
free-text note, hidden worksheet or link to withheld evidence.

## 2. Existing boundaries

- `src/lib/mcp/finance-report.ts:307–364` creates one row per selected line
  but spreads the parent memo, receipt count and payment/bill flags onto
  each. `Receipt` has no split attribution. The export select at :190–212
  orders splits by `sortOrder,id`; explicitly select and verify split
  `userId` as well as project/category ownership.
- `:366–412` derives summaries, pivots, coverage and exceptions. Coverage
  includes account-wide `lastImportAt`. `:415–445` exposes a narrower
  preview than `get_finance_export`; neither exposes raw workbook rows.
  `:453–470` currently assumes non-null numeric counts and boolean flags.
- `src/app/api/finance/accountant-export/route.ts` renders the download.
  `src/lib/mcp/finance-tools.ts` invokes the same builder. Keep the gated
  read tool gated. Do not alter shared ledger filters used by other tools.

## 3. H2a-1 — count once and prevent partial disclosure

1. Validate the owner and load **all siblings** for each selected parent in
   one consistent snapshot. Never turn a corrupt or foreign split into an
   unsplit parent by filtering it out. Fail closed on inconsistent ownership.
2. Compute eligible lines. For a fully included parent emit its owned
   receipt count once, on the first included line in stable order; later
   cells are blank. A real zero stays zero. Add a legend for split workbooks:
   “Receipt count belongs to the bank entry, not the project or category.”
   Unsplit unrestricted workbooks retain their existing layout.
3. When **any** sibling is outside scope, including an existing project
   filter, withhold parent description, receipt count, bill, payment and
   suggestion flags on **all** its included rows. Use blank cells, not
   fabricated false/zero. Suppress parent-only exceptions and references;
   keep the included line’s own category, signed amount and project.
   Do not export sibling ordinals, parent totals or links to parent detail.
   Identifiers used internally for deduplication must not encode hidden
   details. No receipt content is exported in either mode.
4. Restricted Coverage uses selected-line dates/counts only, suppresses
   account-wide `lastImportAt` and always says “Selected lines only;
   account completeness not assessed.” An empty result is not an empty
   bank month. No automatic-check memo or change to Tax Close evidence.

## 4. H2a-2 — optional business scope

Use the **owned accounting role** of each line's project, not its name,
type, default status or parent. Include `STANDARD` (including archived)
and `SHARED_OVERHEAD`; exclude `PERSONAL`; treat null and `UNATTRIBUTED`
as unresolved. An unrecognized role or foreign relation cannot qualify.
Do not infer that a `STANDARD` project is tax deductible.

| Input | Result |
|---|---|
| Omitted or MCP `false` | Existing scope with H2a-1 protections |
| `businessOnly=true` | All eligible lines in the exact account/date scope |
| Plus owned business project | Intersect with the project; never widen scope |
| Plus personal, unattributed, null project or `unassigned=true` | Reject incompatible scope |
| Unknown/foreign project | Same not-found result |
| Malformed/repeated REST flag, conflicting project aliases | Reject before querying; never drop a restriction |

Canonicalize aliases before validation. REST accepts only literal `true`
when present. Carry the flag through `downloadPathForScope`, MCP input and
output schemas, and revalidate ownership/roles on every download. A code
rollback must reject unsupported restricted URLs, never export all lines.

**Separate owner-only and downloadable projections.** For business scope
without a named project, the authenticated owner preview may show unresolved
line counts, inflow and outflow by currency; never include those values in
the workbook or `get_finance_export`. With an explicit project, do not
reach outside that scope for unresolved amounts. Give all restricted files
a generic scope explanation independent of whether personal lines exist.
No personal amounts or counts in either projection. Derive every public
rollup and exception solely from sanitized included rows. Use exact decimals.

Keep the existing 10,000-parent limit before business filtering; refuse
overflow, never truncate. Guard expanded worksheet size separately. Preserve
live-recomputation warnings. No new screen, role edits, version storage,
document index, ZIP, delivery service or schema change.

## 5. Acceptance gates

| Adversarial case | Required result |
|---|---|
| Two receipts, two fully selected splits; reversed input order | Stable first row shows 2; other blank; sum 2. Unsplit zero stays 0. |
| £70 business / £30 personal, both split orders | Only −£70; no £30, £100, excluded label, shared memo, count, suggestion or related exception anywhere in the file. Same protection for a single-project selection. |
| Change only excluded amount, parent total and memo | Sanitized workbook cells and computed read tables identical apart from generation metadata. Inspect all sheets, strings, formulas and links. |
| All personal or no selected lines | No financial rows or exceptions; no evidence of empty bank activity or inferred coverage. |
| Renamed personal project, archived business project, overhead and unassigned | Role wins. Owner-only unresolved summary stays separated by currency. Verify all = included + excluded internally, never publish the difference. |
| Foreign owner, invalid split stamp, removed project or changed role | No disclosure; stale named scope fails closed. |
| Mixed currencies, split refunds, 10,001 fetched parents | No currency mixing; retain signs; overflow rejects without partial output. |
| Same snapshot across preview, read and workbook | Compare shared fields only. Pivots and exceptions agree between read and workbook. Owner-only unresolved summary absent from both. |
| Edited ledger after preview | Live download may change and states that limitation. No saved version or implied approval. |

Test `finance-report.test.ts`, REST route, MCP schema/alias/catalog contracts,
real XLSX cell round-trip and disposable split/account Postgres suites.
Update `docs/finance-mcp.md` and release notes for changed restricted cells.
Run normal CI for changes. The existing export correction and business-role
scope were distinct approval decisions. Neither approves H2b.
