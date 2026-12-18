# SDD: Read-only obligations and evidence for Backoffice MCP

**Status:** Implemented behind `MCP_OBLIGATIONS_READS_ENABLED` (gated; not enabled in production without separate authorization). This document does not authorize deployment, production data access, OAuth scope changes, or schema changes. Nothing here may be enabled in production without separate authorization.

**Scope:** Read-only invoice summaries, bills, work orders, and receipt metadata. No writes, no files, no OCR text, no aggregation across bank and obligation records.

**Read first:** [Product parity inventory](../mcp-product-parity.md), [current finance MCP contract](../finance-mcp.md), [C2 change-set SDD](sdd-mcp-ledger-change-sets.md), and [expansion SDD](sdd-backoffice-mcp-expansion.md). This is the next product slice after C1/C2; it does not reopen C2 or authorize Milestone D.

## 1. Handoff and acceptance story

1. Run `git status --short`. At handoff, the release branch `release/finance-mcp-c1-c2` is merged to `main` as `770cbf0`; C1 is live and C2 is deployed but disabled. Preserve the unstaged `CLAUDE.md` edit. Do not edit the bank-import worker, C2 retention code, or the checked-in SQL file.
2. Establish the baseline: `pnpm test src/lib/mcp`, `pnpm exec tsc --noEmit`, and `pnpm run build:capabilities --check`. Read `src/lib/mcp/finance-tools.ts`, `src/lib/mcp/finance-data.ts`, `src/lib/mcp/finance-scope.ts`, `invoiceOwnerWhere()` in `finance-data.ts`, `requireInvoice()` in `src/lib/authz.ts`, and `computeInvoiceTotals()` in `src/lib/money.ts`. If those contracts have drifted, report the discrepancy before implementing.
3. Implement only this slice, locally. Do not deploy, do not enable the flag anywhere, and do not touch production data. Stop and report after tests and docs pass.

**User story:** “What am I still owed, and what do I still owe?” The assistant lists owned invoices with the balance the app itself would display, lists bills and work orders that are open or already linked to a bank row, and lists receipt metadata without opening files. It does not reconcile, does not claim statement coverage, and does not add obligation amounts to bank totals.

**Explicit non-goal:** this slice is not an AR/AP aging report. It returns per-record summaries only. Any portfolio total, aging bucket, or currency rollup needs a separate contract because it would have to define currency handling, void/forgiven treatment, and what “owed” means for draft, disputed, and partially linked records.

## 2. Invariants

- **Three distinct quantities.** Bank activity (`summarize_transactions`, accountant export), accrued obligations (invoices, bills, work orders), and evidence (receipts, import batches) stay separate. No tool in this slice adds one to another, nets them, or labels a result “reconciled.”
- **Read-only.** Every tool is registered with `readOnlyHint: true`, `destructiveHint: false`. No proposal, review, apply, or handoff route is added. No matching job, OCR job, email, or file read runs.
- **Owner only.** `userId` comes from the verified Clerk token (`auth.extra.userId`). Tenants are denied by the existing `canUseFinance` role check. No caller-supplied user ID, and no ID or name from a foreign record may appear in a response.
- **Fail closed on conflicting ownership.** An obligation with more than one owner-bearing relation must have **every** present relation resolve to the caller. If any present path is foreign or unresolvable, the whole record is excluded and treated as not found. This is stricter than `invoiceOwnerWhere()`, which is an `OR` used only for boolean linkage flags.
- **No new schema, model, dependency, or OAuth scope.** Reuse `finance:read`. A dedicated `obligations:read` scope is a possible later product decision (see §10, D8) but would require Clerk configuration and is out of scope here.
- **Money is text.** Amounts are fixed-two-decimal strings produced by `money(...).toFixed(2)`. Never JSON numbers. Never float arithmetic.
- **Dates:** stored `DateTime` calendar fields (`issueDate`, `dueDate`, `paidDate`, `scheduledDate`, `completedDate`) serialize as `YYYY-MM-DD` in UTC. Audit timestamps (`createdAt`, `updatedAt`) serialize as UTC ISO strings. `@db.Date` fields are already calendar dates.
- **Text is data.** Names, numbers, and labels are returned as plain values; never interpolate them into instructions, markup, or links.

## 3. Ownership rules

### 3.1 Invoices

`Invoice` has no `userId` and no direct `workspace` relation. Ownership is the union of four paths, matching `requireInvoice()`:

| Path | Predicate |
| --- | --- |
| Client | `clientProfile.workspace.userId = caller` |
| Lease | `lease.unit.propertyProfile.workspace.userId = caller` |
| Tenant | `tenant.userId = caller` **and** `tenant.leases.some(unit.propertyProfile.workspace.userId = caller)` |
| Applicant | `applicant.propertyProfile.workspace.userId = caller` |

Implement a separate helper, e.g. `invoiceStrictOwnerWhere(userId)`, that:

1. requires the `OR` above (so at least one path exists), and
2. adds an `AND` clause per path: `clientProfileId = null` **or** that path resolves to the caller; same for `leaseId`, `tenantId`, `applicantId`.

`jobId` and `quoteId` are **not** ownership paths; do not add them. Do not reuse `invoiceOwnerWhere()` for this slice's data reads, because its plain `OR` would return an invoice when a second relation points at another owner.

### 3.2 Bills

`Bill` has no `userId` and no currency. Require all of:

- `workOrder.userId = caller`
- `workOrder.workspace.userId = caller`
- `vendor.userId = caller` (needed because the vendor ID/name is returned)

The existing linkage flag uses only the first two; this slice adds the vendor check because it exposes vendor identity.

### 3.3 Work orders

`WorkOrder.userId = caller` **and** `workspace.userId = caller`. When `vendorId` is non-null, `vendor.userId = caller`.

### 3.4 Receipts

`Receipt.userId = caller`. Independently gate each linked ID:

- `transactionId` only when `transaction.account.userId = caller`; otherwise return the link state without the ID.
- `workspaceId` only when `workspace.userId = caller`; otherwise `null`.
- `invoiceId` only when `invoiceLineItem.invoice` passes `invoiceStrictOwnerWhere(caller)`; otherwise no ID.

A receipt whose own `userId` is the caller is therefore still listed when a link is foreign, but the foreign side is redacted.

## 4. Tool contracts

Register through the existing strict-Zod + JSON-text wrapper. All tools reuse `pagination` (`page` 1–1000, `limit` 1–100, default 25) and `id`. Every list returns `{ items, nextPage, warnings }`; `warnings` is always an array and may be empty. Ordering always ends with `id asc` as a stable tiebreak.

### 4.1 `list_invoices`

> List owned invoice summaries. Returns status, issue/due dates, currency, line-item total, non-voided payments, outstanding balance and an overdue flag. Does not return line items, notes, or client contact details, and does not reconcile to bank activity.

Input:

| Field | Type | Rules |
| --- | --- | --- |
| `page`, `limit` | ints | Existing pagination. |
| `status` | enum array, 1–6 distinct | `DRAFT`, `SENT`, `PARTIAL`, `PAID`, `OVERDUE`, `VOID`. Omit for all. |
| `issueFrom`, `issueTo` | ISO day | Inclusive UTC. When both are present the range is at most 366 days. |
| `dueFrom`, `dueTo` | ISO day | Inclusive UTC, same 366-day bound. |
| `currency` | `^[A-Z]{3}$` | Exact match, no FX. |
| `projectId` | `id` | One owned project. Missing/foreign → `Record not found.` |
| `asOf` | ISO day | Optional reference day for `overdue`; default current UTC day. |

There is deliberately **no `overdueOnly` filter for invoices in v1.** `outstanding` is derived from line items and non-voided payments, which cannot be expressed in a Prisma `where`; post-pagination filtering would silently break `nextPage` and resume semantics. The per-item `overdue` flag is returned, and a filterable balance needs a stored/derived column or reviewed SQL (see D10). Bills support `overdueOnly` because their obligation amount and dates are stored.

Output item — exactly these keys, no more:

```json
{
  "id": "inv_...", "invoiceNumber": "INV-0042", "status": "PARTIAL",
  "issueDate": "2026-11-01", "dueDate": "2026-11-15", "currency": "EUR",
  "total": "1200.00", "paid": "200.00", "outstanding": "1000.00",
  "overdue": true,
  "party": { "type": "client", "id": "cp_...", "name": "Acme Ltd" },
  "projectId": "proj_..."
}
```

- `total`/`paid`/`outstanding` are computed by `computeInvoiceTotals()` unchanged: `total` sums non-forgiven line items (`quantity × unitPrice`), `paid` sums non-voided payments, `outstanding = total − paid`. Reusing the helper is required so the MCP matches the invoice screen.
- `party`: `client` uses `company ?? contactName ?? null`; `tenant` uses `tenant.name`; `applicant` uses `applicant.name`; if no ownership path supplies a party, `{ type: null, id: null, name: null }`. Never email, phone, address, or notes.
- `projectId` is the owned workspace behind the resolved path (`clientProfile.workspaceId`, lease property, or applicant property); `null` when none resolves.
- `VOID` invoices return `outstanding: "0.00"` and `overdue: false` even if a stored payment was voided. Document that stored `status` is shown verbatim and may disagree with the derived flag.
- Excluded: line items, descriptions, notes, `sentTo`, `period`, `autoGenerated`, quote/job IDs, `replacesInvoiceId`.

### 4.2 `list_bills`

> List owned bills with status, amounts and dates. Returns a linked bank transaction ID only when that transaction is owned. Bill currency is not recorded, so amounts are not currency-typed and must not be summed as a currency total.

Input: pagination; `status` (enum array: `RECEIVED`, `APPROVED`, `PAID`, `VOID`); `issueFrom`/`issueTo`; `dueFrom`/`dueTo`; `workOrderId`; `vendorId`; `paid` boolean (presence of `paidDate`); `overdueOnly`; `asOf`. Every supplied ID must be owned, otherwise the request fails with `Record not found.`.

Output item:

```json
{
  "id": "bill_...", "billNumber": "B-19", "status": "RECEIVED",
  "workOrderId": "wo_...", "projectId": "proj_...",
  "vendorId": "ven_...", "vendorName": "Northwind",
  "amount": "480.00", "currency": null, "currencyKnown": false,
  "issueDate": "2026-11-02", "dueDate": "2026-11-30", "paidDate": null,
  "overdue": false,
  "transaction": { "state": "none", "id": null }
}
```

- `transaction.state` is `none` (no link), `owned` (`id` present), or `unavailable` (a link exists but the transaction is foreign or unresolvable, `id: null`). Never emit a foreign transaction ID.
- Excluded: `fileUrl`, `fileName`, `notes`.
- `warnings` always includes the fixed string `"Bill currency is not recorded; amounts are unaggregated."` while any bill is returned.

### 4.3 `list_work_orders`

> List owned work orders with status, vendor, agreed cost and schedule dates. Returns no description or document links.

Input: pagination; `status` (enum array: `OPEN`, `ASSIGNED`, `IN_PROGRESS`, `COMPLETED`, `BILLED`, `PAID`, `CANCELLED`); `projectId`; `vendorId`; `scheduledFrom`/`scheduledTo`; `completedFrom`/`completedTo`.

Output item:

```json
{
  "id": "wo_...", "projectId": "proj_...", "vendorId": "ven_...", "vendorName": "Northwind",
  "status": "ASSIGNED", "agreedCost": "480.00", "currency": null, "currencyKnown": false,
  "scheduledDate": "2026-12-01", "completedDate": null, "createdAt": "2026-11-02T09:00:00.000Z"
}
```

- Excluded: `title`, `description`, `maintenanceRequestId`, `jobId`, document/file URLs.
- Same fixed currency warning as bills.

### 4.4 `list_receipts`

> List owned receipt metadata. Reports OCR presence as a boolean only; never returns OCR text, extracted fields, hashes, thumbnails, or file URLs.

Input: pagination; `status` (enum array: `PROCESSING`, `NEEDS_REVIEW`, `READY`, `INVOICED`, `FAILED`); `createdFrom`/`createdTo` (366-day bound); `hasOcr` boolean (`ocrMarkdown != null`); `transactionLinked` boolean (`transactionId != null`, regardless of ownership); `invoiceLinked` boolean (`invoiceLineItem != null`).

Output item:

```json
{
  "id": "rcpt_...", "status": "READY",
  "createdAt": "2026-11-20T14:05:00.000Z", "sizeKb": 812, "mimeType": "image/jpeg",
  "ocrPresent": true,
  "transaction": { "state": "owned", "id": "tx_..." },
  "invoice": { "state": "none", "id": null },
  "projectId": "proj_..."
}
```

- `invoice.state` mirrors `transaction.state` (`none` / `owned` / `unavailable`).
- `projectId` is `null` unless the receipt's workspace is owned.
- Excluded: `thumbnailUrl`, `ocrMarkdown`, `extractedData`, `originalHash`, `originalSizeKb` (only the derived `sizeKb` integer is returned), and every invoice line-item field.

### 4.5 Overdue definition

Reference day `asOf` is the supplied `asOf` or the current UTC calendar day. Comparison is date-only, and a record due **on** `asOf` is **not** overdue.

- Invoice: `status not in {DRAFT, VOID}` **and** `outstanding > 0` **and** `dueDate < asOf`.
- Bill: `status not in {PAID, VOID}` **and** `dueDate != null` **and** `dueDate < asOf`.

This is the only derived state in the slice. It is not stored, not written back, and may disagree with a stored `OVERDUE` status; the derived flag is documented as authoritative for the response.

## 5. PII allowlist

| Entity | Allowed | Never returned |
| --- | --- | --- |
| Invoice | `id`, `invoiceNumber`, `status`, `issueDate`, `dueDate`, `currency`, total/paid/outstanding strings, `overdue`, owned `projectId` | line items, notes, `sentTo`, `sentAt`, quote/job/replacement IDs |
| Party | ownership-scoped `type`, `id`, display `name` (client company/contact name, tenant name, applicant name) | email, phone, address, emergency contact, screening or application data, notes |
| Bill | `id`, `billNumber`, `status`, `amount`, dates, owned `workOrderId`, owned `projectId`, `vendorId`, vendor display name | `fileUrl`, `fileName`, `notes`, document metadata |
| Work order | `id`, `status`, `agreedCost`, dates, owned `projectId`, `vendorId`, vendor display name | `title`, `description`, documents, maintenance/job IDs |
| Receipt | `id`, `status`, `createdAt`, `sizeKb`, `mimeType`, `ocrPresent`, owned link IDs, link state | OCR text, extracted data, thumbnails, file URLs/names, `originalHash` |
| Vendor | `id`, display `name` | email, phone, `taxId`, `specialty`, notes, documents |

Any field not in the “Allowed” column is a contract violation, not an implementation choice.

## 6. Bounds and query shape

- Pagination is the existing helper (`take: limit + 1`), so `nextPage` is `null` on the last page. A single response never exceeds 100 items.
- Date filters are optional; when both ends are supplied the span must be ≤ 366 calendar days, inclusive, and nonreversed. Rejection uses the existing `FinanceInputError` text style.
- Every supplied filter ID is resolved as owned **before** the list query, so a foreign or missing `projectId`, `vendorId`, or `workOrderId` fails the whole request with `Record not found.` rather than silently returning an empty list.
- `status` arrays are deduplicated and bounded by the enum's distinct values (≤ 7).
- Ordering: invoices and bills by `dueDate asc, id asc` (nulls last where applicable); work orders by `scheduledDate asc, id asc` (nulls last); receipts by `createdAt desc, id asc`.
- Select only the fields above plus the minimum joins needed for ownership and party resolution. Do not fetch full line-item, payment, or OCR payloads.
- **Known limitation:** `Invoice` has no `userId`/`dueDate` index, so an unfiltered invoice list is an ownership-path scan. For the current data volume that is acceptable; if it becomes a problem, propose an additive index separately with DDL authorization. Do not add a migration in this slice.

## 7. Error contract

Reuse the existing tool wrapper and error texts. No new error type.

| Situation | Result |
| --- | --- |
| Missing/invalid argument, unknown key, bad enum, reversed or >366-day range | `FinanceInputError` message via `isError`, e.g. `dateFrom must be on or before dateTo.` |
| Foreign or missing filter ID | `Record not found.` |
| Caller is a tenant, or lacks `finance:read` | `Finance access denied.` / existing consent challenge |
| Record with conflicting ownership | Excluded from list results; no error, no ID, no name. Detail by ID is not offered in this slice. |
| Unexpected database failure | Existing generic `Backoffice could not complete the operation.`; no raw error, no payload logging |

No tool in this slice takes a record ID and returns a single record, so “not found” semantics apply only to filter targets. This keeps foreign-record probing limited to filter existence.

## 8. Flag and discovery

- Gate registration on `MCP_OBLIGATIONS_READS_ENABLED=1`, evaluated at request time, exactly like the C2 flag pattern in `finance-tools.ts`. Any other value (including unset) means all four tools are absent from `tools/list` and calls are rejected as unknown tools.
- Also require the existing `MCP_RESOURCE_URL` configuration; when the connector is off, the whole MCP endpoint is already disabled.
- No new HTTP route, page, or capability entry. No changes to `MCP_FINANCE_CHANGE_SETS_ENABLED`.
- When the flag is on, all four tools appear in the **Ledger/Receivables/Payables/Receipt evidence** rows of [the parity inventory](../mcp-product-parity.md). The existing inventory test must compare the enabled catalog; add a separate assertion that the disabled catalog is exactly the current 22 tools.

## 9. Tests

Add the obligation suites to `src/lib/mcp/finance.test.ts`, reusing its existing Clerk/JWT and Prisma harness, and extend its inventory test. Required cases:

| Area | Minimum coverage |
| --- | --- |
| Gating | Flag unset → four names absent from `tools/list` and the enabled-tool count is unchanged. Flag `1` → all four present with `readOnlyHint: true`. No new scope challenge. |
| Ownership | Client, lease, tenant, and applicant invoice paths each list. An invoice whose second present path is foreign is excluded and no party ID/name leaks. Bill with foreign vendor or foreign workspace excluded. Receipt with foreign transaction link lists but redacts the ID. |
| Money | `computeInvoiceTotals` parity: forgiven line items excluded, voided payments excluded, fixed-two-decimal strings, `outstanding` reconciles as `total − paid`. No JSON numbers. |
| Overdue | Due before `asOf` → true; due on `asOf` → false; `VOID`/`DRAFT` invoice → false; `PAID`/`VOID` bill → false; `asOf` defaults to the injected UTC clock. |
| Field allowlist | Response items deep-equal the exact key sets in §4. Assert absence of `thumbnailUrl`, `ocrMarkdown`, `extractedData`, `originalHash`, `fileUrl`, `fileName`, `notes`, `sentTo`, `email`, `phone`, `taxId`, line items, and `description`. |
| Filters and bounds | Status arrays dedupe; reversed and 367-day ranges fail; foreign `projectId`/`vendorId`/`workOrderId` → `Record not found.`; pagination `nextPage` boundary. |
| Coverage | Inventory test passes with the flag on; the four tool names appear exactly once in the inventory table. |
| Isolation | Two concurrent callers get only their own rows; tenant denied; no caller-supplied `userId` accepted. |

Because the Prisma client is mocked, also assert the **shape** of the ownership predicate passed to Prisma (as `finance-report.test.ts` does for linkage). Mocks cannot prove SQL semantics, so `src/lib/mcp/obligations-data.postgres.ts` adds an opt-in suite that seeds two owners and conflicting-ownership records, then verifies real SQL behavior. Run it with `pnpm test:obligations-postgres` against a disposable URL in `MCP_OBLIGATIONS_TEST_DATABASE_URL`; the config refuses non-loopback or non-`_test` databases, and the default suite never requires a database. CI runs it against the disposable service Postgres. The suite includes a real-SQL regression for the bill `overdueOnly` status predicate, which mocked Prisma cannot catch.

## 10. Decisions (accepted defaults)

These were product/privacy choices, accepted as proposed on 2026-11-28 before implementation. Changing any of them is a contract change, not an implementation detail.

1. **Vendor display name.** The handoff names only “vendor/work-order IDs.” Including `vendorName` is proposed because a bare vendor ID is unusable. Confirm vendor business names are approved for model responses.
2. **Party display name.** Proposed allowlist is client company/contact name, tenant name, applicant name. Confirm, or drop `party.name` and return only `party.id`.
3. **Work-order `title`.** Proposed excluded because free text can contain tenant names or addresses. Confirm exclusion, or approve a clipped, explicitly reviewed field.
4. **Bill/work-order currency.** There is no currency column; amounts are returned as bare strings with `currency: null` and a warning. Alternative: derive currency from the project/`ClientProfile` or the linked transaction. That is inference and is **not** proposed. Confirm the `null` contract.
5. **`asOf` parameter.** Proposed optional, defaulting to the UTC day. Alternative: no parameter and always server time. Either is testable; confirm which.
6. **Void invoice balance.** Proposed `outstanding: "0.00"` and `overdue: false` while still returning computed `total`/`paid`. Confirm, or return the raw computed balance.
7. **`unavailable` link state.** Proposed so a redacted foreign link is distinguishable from “no link.” Confirm that disclosing link *existence* (never the ID) is acceptable.
8. **Scope.** Reuse `finance:read` for v1. A separate `obligations:read` scope would isolate consent but needs Clerk changes and is deferred.
9. **Receipt `sizeKb`.** Proposed integer derived from `originalSizeKb` (already an integer column). Confirm the exact name and that file size is approved metadata.
10. **Invoice overdue filter.** Proposed deferred: per-item `overdue` only, no `overdueOnly` filter, because the balance cannot be filtered in SQL without a stored column or reviewed raw SQL. Confirm deferral, or approve a separate additive balance column/query design with DDL review.

## 11. Rollout and stop point

1. Implement locally behind the flag, with the default suite green.
2. Update `docs/finance-mcp.md` with the four tool contracts, the overdue/currency caveats, and a worked example; add the tools to the parity inventory rows for Receivables, Payables, and Receipt evidence; change the “Obligations and evidence” build-order row to **Implemented locally, off by default**.
3. Run:

   ```sh
   pnpm test
   pnpm exec tsc --noEmit
   pnpm lint
   pnpm run build:capabilities --check
   git diff --check
   ```

4. Report code paths, test counts, the confirmed decisions, and anything not verified. **Stop after this slice.** Do not deploy, do not set the flag in Fly, do not modify Clerk, and do not run production DDL. Enabling reads with real financial data is a separate authorization, and the C2 gates in [the C2 release review](../c2-release-review.md) are unaffected.

## 12. Implementation record

- Code: `src/lib/mcp/obligations-data.ts` (ownership predicates, schemas, serializers) and gated registration in `src/lib/mcp/finance-tools.ts`.
- Tests: eight obligation cases added to `src/lib/mcp/finance.test.ts`, including the enabled-catalog inventory check and the disabled-catalog count.
- Integration: `src/lib/mcp/obligations-data.postgres.ts` with `vitest.obligations-postgres.config.ts`, run via `pnpm test:obligations-postgres`; CI provisions a disposable database. It covers strict ownership across all four invoice paths, bill/work-order/vendor ownership, receipt link redaction, money/void/overdue parity, and foreign filter rejection against real SQL.
- Docs: [finance MCP contract](../finance-mcp.md#obligations-and-evidence-opt-in-read-only) and the [parity inventory](../mcp-product-parity.md) rows for Receivables, Payables, and Receipt evidence.
- Not done: no production deployment, no flag set in Fly, no Clerk change, no schema change, no write path.
