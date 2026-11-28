# Backoffice MCP expansion — Software Design Document

**Status:** Proposed for implementation. This document does not authorize deployment, production data access, schema changes, or unattended actions.

**Repository:** `backoffice-ai` · **Entry point:** `src/app/mcp/route.ts`

## 1. Handoff instructions

Implement **Milestone A only** on the first pass. Stop after its tests and documentation pass, and report results for review. Milestone B is specified so A does not paint it into a corner; start B only when explicitly requested. Milestones C and D are sequenced follow-ups, **not** implementation specs. Do not fill in missing product decisions yourself.

Before editing:

1. Run `git status --short`. Preserve existing changes. Do not edit the bank-import worker or handoff files.
2. Read `docs/finance-mcp.md`, `src/lib/mcp/finance-tools.ts`, `src/lib/mcp/finance-data.ts`, and `src/lib/mcp/finance.test.ts`. Use the source if line numbers or prose have drifted. If the tool contract or schema no longer matches this SDD, report the mismatch before changing behavior.
3. Run `pnpm test src/lib/mcp/finance.test.ts` to establish a baseline. Use mocks and synthetic fixtures; do not call the deployed MCP, open a bank session, read real financial records, or print credentials.

## 2. Goal and non-goals

The first user journey is: **“Prepare my 2025 records for my accountant.”** The assistant confirms the date range and accounts, can optionally narrow to one project, previews the scope and totals, and gives the user an authenticated workbook download. It does not change books, send the file, choose an accounting basis, decide deductibility, or claim the period was reconciled to statements.

This covers the biggest correctness and discovery gaps from the app audit. It does not mirror every app screen. Existing Clerk OAuth, stateless MCP transport, role checks, bank-login/MFA flows, and in-app screens stay as they are. No new Prisma models, dependencies, or OAuth scopes are needed for A or B.

## 3. Milestone A — Correct the ledger reads and expose project discovery

### A1. Split read scope from write eligibility

Today `financeTransactionWhere()` is used for both reads and edits. Its `invoicePayment: null`, `invoicePaymentSuggestions: { none: {} }`, and `bill: null` predicates hide linked ledger rows from both list and summary. Change `finance-data.ts` as follows:

- Add a shared owner predicate `{ account: { userId } }`. Use it for reads. Keep a **separately named** editable predicate which adds all three existing relationship exclusions exactly as they are. Apply the editable predicate inside the Prisma `update` call, not just in a pre-check. **Any** suggestion (including `DISMISSED`) or payment relation (including voided) still blocks edits in this milestone. Foreign, protected, and missing update IDs produce the same `Record not found.` result. Do not change create behavior or run matching jobs.
- Keep existing filters, sort, pagination, amount strings, date format, and inclusive UTC day bounds. `projectId` omitted = all; a string = that owned project; `null` = physically unassigned (`workspaceId: null`). A malformed cross-owner project relation is still visible in the all-projects ledger with `projectId` and `projectName` redacted; it does not count as physically unassigned. Keep this distinction in the docs and tests. Do not expose IDs or names from foreign related records.
- Use the **same read filter** in `list_transactions` and in both `summarize_transactions` group-by queries. Do not join or add invoice totals, payment amounts, or bill amounts to bank amounts. A linked ledger row contributes exactly once. Do not reuse the editable predicate in any reporting path.

### A2. Keep response compatibility; annotate the list

- `list_transactions` keeps `{ items, nextPage }` and its existing item fields. Add `linkage: { invoicePayment: boolean, pendingInvoicePaymentSuggestion: boolean, bill: boolean }` to **list items only**. Do not add these fields to create/update results. Select only the minimum fields needed for the flags. Use a list-only select/serializer or a shared helper called only by the list/report paths; do not fetch full nested records.
- Set `invoicePayment` true only for a non-voided payment (`voidedAt: null`) with an owned invoice. Set `pendingInvoicePaymentSuggestion` true only for at least one suggestion with `status: PENDING`, `userId` equal to the caller, and an owned invoice. Set `bill` true only if its parent work order and that work order's workspace are owned by the caller. Use filtered relation selections with `select: { id: true }` and add `take: 1` to the suggestions selection. Convert presence to booleans and discard nested selections from the response. Flags describe visible evidence, **not** edit eligibility or bank reconciliation. Do not return nested invoice, bill, payment, or suggestion IDs, notes, or reasons.
- `Invoice` has **no direct `workspace` relation**. For these flags, build a typed `Prisma.InvoiceWhereInput` matching the four ownership paths used by `requireInvoice` in `src/lib/authz.ts`, without the workspace ID restriction: `clientProfile.workspace.userId`; `lease.unit.propertyProfile.workspace.userId`; `tenant.userId` **and** `tenant.leases.some.unit.propertyProfile.workspace.userId`; or `applicant.propertyProfile.workspace.userId`. Do not call `requireInvoice` per transaction or infer invoice ownership from the transaction's project. Test client and property paths plus an invoice with no matching ownership path.
- `summarize_transactions` keeps `{ dateFrom, dateTo, currencies }` with existing fixed-two-decimal string fields and numeric counts. Totals still include transfers and still group by account currency, without FX. Inflow sums nonnegative amounts; outflow is the positive magnitude of negatives; net is inflow minus outflow. Do not add a transfer-exclusion switch or rename these fields as profit, income, or deductible expenses.
- Update descriptions in `finance-tools.ts` and the contract in `docs/finance-mcp.md`. Document the intentional change in results: linked rows now appear in reads, so historical totals may increase or decrease. Existing edit protections and permissions are unchanged. No client version negotiation.

### A3. Add two read-only project tools

Use the existing strict Zod and registration wrappers. Query `prisma.workspace`, never a client profile or property profile directly. Derive `userId` only from the authenticated context. Return exactly `{ id, name, slug, type, isActive }`; return the database `WorkspaceType` enum unchanged. Never include contacts, addresses, tenant data, or arbitrary nested records.

| Tool | Input | Output and behavior |
|---|---|---|
| `list_projects` | Existing `page`, `limit`; optional `isActive: boolean` | `{ items, nextPage }`, same paging helper; order by name ascending, then ID ascending; omit `isActive` to include both active and inactive projects. Query projects independently of transaction visibility. |
| `get_project` | `{ id }` using existing ID validator | One project; missing or foreign ID → `Record not found.`. |

No project creation, update, assignment, or delete in A. Existing `finance:read` and tenant role restrictions apply to both tools. Add both to `docs/finance-mcp.md`.

### A4. Tests and stop point

Extend `src/lib/mcp/finance.test.ts`. Replace the old blanket assertion against project tool names with an exact tool-name allowlist (current 17 plus these two). Replace tests expecting linked rows to be filtered **on reads**, not tests enforcing protected writes. Keep existing OAuth, role, and concurrent-user tests. If you extend the Prisma mock, reset new mocks in the existing test setup.

| Case | Expected result |
|---|---|
| Owned transaction with live invoice payment, one with pending suggestion, one linked to bill | All appear in the ledger. Each sets its own flag. Both summary queries use the same owner/date/project filter as list, with only the sign predicate added for aggregation. |
| Voided payment, dismissed suggestion, or foreign related record | Ledger row remains visible. The relevant flag is false. Selected nested data or foreign IDs are not returned. Any actual protected relation still prevents editing. |
| Normal write, linked write, and read-only token write attempt | Normal authorized write retains old shape; protected rows still fail with `Record not found.`; read-only token cannot write. Assert all three relationship predicates are present in the atomic write query. |
| UTC boundary, reversed dates, project string/null/omitted | First and last millisecond included; out-of-range rows excluded by the predicate; reversed dates rejected. Test the exact Prisma `where` shape for all three project cases. |
| Cross-owner project relation and cross-owner project lookup | Foreign project fields redact to null in list; lookup gives the same error as missing; neither project tool accepts caller-supplied `userId`. |
| Inactive or zero-transaction owned project | Discoverable when filter permits; no transaction query required. Test stable ordering, `nextPage`, and `isActive: false`. |
| EUR and USD, zero amount, linked positive and negative rows | Exact string totals and numeric counts per currency. Confirm the tests would fail if the old read exclusions returned. |

When mocking Prisma, assert the query predicates and selected fields as well as the response. Returning a linked mock row by itself does not prove the production query would include it.

Run from the repo root:

```sh
pnpm test src/lib/mcp/finance.test.ts
pnpm exec tsc --noEmit
pnpm exec eslint src/lib/mcp
git diff --check
```

If generated Prisma types are missing or a baseline command fails, report the exact blocker. Do not connect Prisma to a real database to fix it. Report files changed, test results, and what was intentionally not implemented. **Stop here.**

## 4. Milestone B — Bounded accountant preview and workbook (separate approval)

### B1. One report builder, two entry points

Add a shared server-only builder in `src/lib/mcp/finance-report.ts`. Add a strict, read-only `preview_finance_export` tool and an owner-authenticated download route at `src/app/api/finance/accountant-export/route.ts`. The route uses the app's Clerk session `auth()` plus the same tenant-role exclusion as MCP; it does not accept transmitted OAuth tokens, user IDs, credentials, or public share links. Verify ownership again on **every** download. Return unauthorized for no session, forbidden for tenants, and the same not-found response for foreign/missing selected accounts or project IDs. A link is a navigation aid, not an access token.

Both entry points use the same validated scope:

| Field | Contract |
|---|---|
| `dateFrom`, `dateTo` | Required ISO dates. Inclusive UTC, nonreversed, at most 366 calendar days inclusive. Do not default to the current year. |
| `accountIds` | Required array of 1–50 distinct owned IDs. Fail the entire request if any ID cannot be resolved; do not silently drop it. No implicit all-accounts export. |
| `projectId` | Optional owned project ID or null, same semantics as A. A supplied string must resolve to an owned project even when it has zero rows. |

Download query parameters: `dateFrom`, `dateTo`, repeated `accountId`, and one optional `projectId`; for null use `unassigned=true` instead. Reject duplicate scalar parameters, `projectId` combined with `unassigned`, `unassigned` values other than `true`, and unknown parameters. Use `URLSearchParams` to build the returned relative `downloadPath`. Tell the assistant to use the configured Backoffice app origin and not to fetch the file or forward it to third parties. Preview and download separately query current data; explicitly warn that the workbook may differ if books change between requests.

### B2. Fetch, classify, and total rows

1. Validate scope and resolve all owned account/project IDs. Fetch owned rows with the read predicate from A, applying all scope constraints in the Prisma query, ordered by date ascending then ID ascending. Use a single bounded results query with `take: 10001`; if more than 10,000 rows match, fail with “Export exceeds 10,000 transactions. Choose fewer accounts or a shorter period.” Do not truncate, silently split, fetch unbounded pages, or produce a partial workbook. Use the returned row set to compute all workbook tabs; do not issue an independent totals query. Keep list-compatible linkage flags. Select receipt metadata scoped to the caller; expose only an owned receipt count, not bytes, URLs, OCR output, or receipt IDs. Where inspecting related account/category/project records, select narrowly and check independent owner fields.
2. Keep original signed decimal amounts; use `src/lib/money.ts`, never JS floating-point arithmetic, for totals. Currency comes from the account. Do not convert currencies. Write two-decimal strings (including in the workbook). Do not add invoice, receipt, or bill amounts to bank totals. Unlinked invoices and bills are not part of this bank-activity export.
3. Resolve a current, owned category before using the existing legacy `Transaction.category` label. If a non-null category ID cannot be resolved as owned, treat it as uncategorized and do not return that ID. If category ID is null and a nonblank legacy label exists, use the legacy label. Keep current category IDs, legacy labels, and uncategorized as distinct grouping keys so equal names do not merge unrelated categories. Include owned group tax type and schedule ref as informational metadata only.
4. Flag `isTransferCategorized` only for a resolved current or legacy label equal to `account transfer` after trimming and case normalization. Treat this as a recorded category, **not a confirmed matched transfer**. No fuzzy matching, inferred transfers, or blanket exclusion of `non_deductible` categories. Every row stays in the ledger tab. Summary offers both gross bank totals and totals excluding only labeled transfers; call the latter “bank activity excluding categorized transfers,” not profit or taxable income.
5. Exception codes: `UNCATEGORIZED`, `CATEGORIZED_TRANSFER`, `PENDING_INVOICE_MATCH`. A row can have multiple codes. Include one exception row per transaction and code. Do not infer “missing receipt required,” deduplicate transactions, or invent matches. Capture dataset-level limitations in the Coverage tab.

### B3. Output contracts

`preview_finance_export` returns JSON text using the existing MCP response wrapper: `{ scope, generatedAt, rowCount, currencies, coverage, warnings, downloadPath }`. `currencies` is an array of `{ currency, all: { inflow, outflow, net, count }, excludingCategorizedTransfers: { inflow, outflow, net, count } }`. `coverage` is one row per selected account, including zero-row accounts: `{ accountId, accountName, currency, lastImportAt, rowCount, firstObservedDate, lastObservedDate, reconciliationStatus: 'not_verified' }`. Use UTC ISO datetime strings for `generatedAt` and `lastImportAt`; observed dates are ISO day strings or null. `scope` repeats the validated dates, account IDs, and the project filter if supplied. Warnings are human-readable; always include unverified statement coverage, transfer-category-only treatment, and preview/download recomputation. Preview returns no ledger rows or descriptions.

The authenticated route returns one `.xlsx` using the existing `xlsx` dependency, with these tabs in order:

| Sheet | Columns/content |
|---|---|
| `Transactions` | Transaction ID, date, account ID/name, currency, signed amount, description, project ID/name, category ID/label/group, tax type, schedule ref, categorized-transfer flag, invoice-payment flag, pending-match flag, bill flag, receipt count. No raw payloads, account numbers, free-form notes, or attachments. |
| `Summary` | Rows for the two currency rollups above and gross totals by category within currency. Use columns rollup type, currency, category ID/label, inflow, outflow, net, count. Grouped gross totals must sum to gross currency totals. |
| `Coverage` | Requested dates and project scope, generation timestamp, warnings, and the per-account fields above. Zero observed rows or a recent `lastImportAt` does not establish completeness. Import preview checks are not a period-level reconciliation; status remains `not_verified`. |
| `Exceptions` | Transaction ID, exception code. Header still present if there are no exceptions. |

Use explicit XLSX text cells for untrusted strings and amounts; do not create formula cells, links, or macros. Fixed filename `backoffice-accountant-YYYY-MM-DD-to-YYYY-MM-DD.xlsx` from validated dates only. Use `Content-Disposition: attachment`, XLSX content type, and `Cache-Control: private, no-store` on success and `no-store` on errors. Do not save the workbook to a public bucket, create export records, or persist jobs in this milestone. If wider coverage or larger exports are required, stop and propose a separately reviewed design rather than weakening limits.

### B4. Acceptance and test plan

- Add builder and route tests with synthetic inputs. Validate size/date/account bounds, foreign and missing IDs, tenant/no-session denial, zero-row coverage, formula-looking text, and no leaked nested metadata. Use the actual workbook encoder in at least one test and reopen its output with `xlsx` to check all four tabs, no formula cells, and exact text amounts.
- Golden fixture: owned USD bank deposit `125.25` with invoice payment, vendor debit `-20.10` linked to bill, transfer debit `-50.00` and credit `50.00` on a second USD account, uncategorized debit `-5.15` with a pending suggestion; owned EUR debit `-10.00`; one additional owned USD account with no rows. Give each transfer the category label `Account transfer`. Expect USD gross `175.25` in, `75.25` out, `100.00` net, count `5`; USD excluding categorized transfers `125.25` in, `25.25` out, `100.00` net, count `3`; EUR gross and adjusted `0.00` in, `10.00` out, `-10.00` net, count `1`. Expect six ledger rows, separate EUR totals, two categorized-transfer exceptions, and both uncategorized and pending-match exceptions for the same USD row. Include a foreign row and a row just outside the range and prove they do not contribute; assert the actual scope sent to Prisma. All selected accounts, including the empty one, appear in Coverage with `not_verified`.
- Validate numerical parity against **the same scoped ledger rows** as the transaction view. Do not assert that gross bank totals match dashboard KPIs: KPI category exclusions and FX are different by design. Compare preview and workbook on unchanged fixtures, and test the size boundary at 10,000/10,001. Confirm no database mutation, side-effect job, or external send occurs.
- Update `docs/finance-mcp.md` with the new tool, download/auth behavior, exact report exclusions, and a 2025 example. Run the A checks plus any new builder/route tests and lint the new route. Stop and report; do not deploy.

## 5. Later milestones — backlog, not delegated implementation

| Milestone | Outcome | Design gate |
|---|---|---|
| **C — Review and cleanup** | Targeted uncategorized/amount filters, import history and statement-check evidence where available, rule preview, approved batch category and project assignment | Specify change-set storage, authenticated approval, expiry, stale-state checks, all-or-nothing apply, idempotency, audit/undo strategy, and linked-row eligibility before adding writes. An OAuth write grant or a tool argument like `confirmed: true` is not an approval record. |
| **D1 — Receivables and payables reads** | Invoice/balance/payment status; bill/vendor/work-order status; distinguish linked bank rows from standalone accounting records | Define owner checks, customer/vendor data minimization, and currency/void/payment semantics. Don’t sum posted cash and invoice balances as if they were one measure. |
| **D2 — Client and property operations reads** | Jobs/time/quotes, occupancy/lease expiry, maintenance status | Design separate scopes or explicit permission expansion before exposing sensitive domains; default to no tenant or applicant PII. Drafting is a later decision. |
| **Intentional exclusions** | No routine MCP access to credentials, live bank control, money movement, raw screening documents, signatures, public submissions, destructive operations, or external sends | Keep these with the appropriate app role and attended UI approval. Don’t add a generic API, browser, or SQL tool to bypass the boundary. |

## 6. Definition of done for the accountant journey

On an agreed period and explicit set of owned accounts, a read-only connection can discover projects, preview an export, and return a private app download. The workbook lists each in-scope ledger row once, its totals can be traced to those rows, and it makes linkage and unverified coverage visible. An accountant can review it without being told it is a reconciled ledger, a profit report, or a tax return. No books change and nothing is sent.
