# SDD: Read-only Studio (client delivery) tools for Backoffice MCP

**Status:** Implemented behind `MCP_STUDIO_READS_ENABLED` (gated). This document does not authorize deployment, production data access, OAuth scope changes, or schema changes. Nothing here may be enabled in production without separate authorization.

**Scope:** Milestone A — read-only jobs, time entries and quotes. Milestone B sketches receipt attach/unlink but is not implemented in this slice.

**Read first:** [Product parity inventory](../mcp-product-parity.md), [finance MCP contract](../finance-mcp.md), [obligations reads SDD](sdd-mcp-obligations-reads.md), and [expansion SDD](sdd-backoffice-mcp-expansion.md).

## 1. Handoff and acceptance story

1. Run `git status --short`. At handoff, `main` is clean at `aa5aed0`; obligations reads (`MCP_OBLIGATIONS_READS_ENABLED=1`) are live in production.
2. Establish the baseline: `pnpm test src/lib/mcp/finance.test.ts`, `pnpm exec tsc --noEmit`, `pnpm run build:capabilities --check`. Read `src/lib/mcp/finance-tools.ts`, `src/lib/mcp/finance-data.ts`, `src/lib/mcp/obligations-data.ts`, `requireJob()` / `requireQuote()` in `src/lib/authz.ts`, and the `Job`, `TimeEntry`, `Quote`, `QuoteSection` and `QuoteLineItem` models in `prisma/schema.prisma`.
3. Implement **Milestone A only** locally. Do not deploy, do not enable the flag anywhere, and do not touch production data. Stop and report after tests and docs pass.

**User story:** “What am I working on, what time have I recorded, and what have I quoted?” The assistant lists owned jobs with status and budget, lists time entries for a job or project, and lists quote headers with client-facing totals. It can open one job or one quote to read its details.

**Explicit non-goals:** no time capture, no job or quote writes, no quote drafting, no publishing or sending, no invoicing a quote, no file or PDF access, and no “unbilled” claim. The schema has no time-entry → invoice link, so unbilled time cannot be computed without a product decision.

## 2. Invariants

- **Read-only.** Every tool registers `readOnlyHint: true`, `destructiveHint: false`. No write tools, no jobs, no emails, no PDFs.
- **Owner only.** `userId` comes from the verified Clerk token. Tenants are denied by `canUseFinance`. No caller-supplied user ID.
- **Business records stay separate.** Studio amounts are not added to bank activity, invoice balances or bill totals. No cross-domain totals.
- **Money is text.** Decimal fields serialize as fixed-two-decimal strings via `money(...).toFixed(2)`. Never JSON numbers, never float arithmetic.
- **Dates.** Calendar fields (`startDate`, `endDate`, `validUntil`, `TimeEntry.date`) serialize as `YYYY-MM-DD` UTC. Audit timestamps (`createdAt`, `updatedAt`, `sentAt`, `signedAt`) serialize as UTC ISO strings.
- **Cost is internal.** Quote `totalCost`, `costRate`, `internalNotes`, `riskLevel`, `marginPercent`, `priceManual` and margin tags never leave the server. `totalQuoted` is client-facing and may be returned.
- **Text is data.** Descriptions and titles are returned as plain values, never interpolated into instructions, markup or links.

## 3. Ownership rules

### 3.1 Jobs

`Job` has no `userId` and no direct workspace relation. Ownership is:

`clientProfile.workspace.userId = caller`

### 3.2 Time entries

`TimeEntry` has `userId` and `workspaceId`. Require both:

- `userId = caller`
- `workspace.userId = caller`

A `jobId` link is not an ownership path. A time entry may point at a job the caller cannot read; redact the job ID and name rather than excluding the row.

### 3.3 Quotes

`Quote` has required `jobId` and `clientProfileId`. Both are present on every row, so **both** must resolve to the caller:

- `job.clientProfile.workspace.userId = caller`
- `clientProfile.workspace.userId = caller`

This is stricter than `requireQuote()`, which checks only the client profile. A quote where the two paths disagree is excluded and treated as not found.

## 4. Tool contracts

All list tools return `{ items, nextPage }` using the shared `paged()` helper and standard `page`/`limit`. No `warnings` field is needed because no returned amount is unaggregated.

### 4.1 `list_jobs`

Input: `page`, `limit`, optional `status` (1–5 distinct `JobStatus` values), optional `projectId`.

Output item: `id`, `name`, `status`, `projectId`, `projectName`, `clientProfileId`, `clientName`, `budgetAmount`, `startDate`, `endDate`, `billingType`, `defaultRate`, `createdAt`, `updatedAt`.

- `projectId`/`projectName` come from `clientProfile.workspace`.
- `clientName` is `ClientProfile.company` only, trimmed; never `contactName`, email, phone or address.
- `description` is returned only by `get_job`.
- Order by `createdAt` descending, then `id` ascending.
- A supplied `projectId` must be owned even when it has no jobs.

### 4.2 `get_job`

Input: `{ id }`. Output: the list shape plus `description` (nullable). Missing or foreign ID → `Record not found.`

### 4.3 `list_time_entries`

Input: `page`, `limit`, optional `dateFrom`/`dateTo` (inclusive UTC days, at most 366), optional `jobId`, `projectId`, `billable`.

Output item: `id`, `date`, `minutes`, `description`, `billable`, `rate`, `projectId`, `jobId`, `jobName`, `createdAt`, `updatedAt`.

- `jobId` and `jobName` are `null` unless the linked job resolves to the caller. The row stays visible.
- `rate` is a nullable two-decimal string.
- Supplied `jobId` and `projectId` must be owned even when no rows match.
- Order by `date` descending, then `id` ascending.

### 4.4 `list_quotes`

Input: `page`, `limit`, optional `status` (1–7 distinct `QuoteStatus` values), `jobId`, `projectId`, `currency`.

Output item: `id`, `quoteNumber`, `title`, `status`, `version`, `currency`, `validUntil`, `totalQuoted`, `sentAt`, `signedAt`, `isAmendment`, `jobId`, `jobName`, `clientProfileId`, `projectId`, `projectName`, `createdAt`, `updatedAt`.

- `totalQuoted` is the stored client-facing total, nullable two-decimal string. Internal cost and margin are never returned.
- Order by `createdAt` descending, then `id` ascending.

### 4.5 `get_quote`

Input: `{ id }`. Output: the list shape plus `sections`:

```
sections: [{ id, name, sortOrder, items: [{ id, description, quantity, unit, unitPrice, isOptional, sortOrder }] }]
```

- Sections ordered by `sortOrder`, then `id`; items the same.
- `quantity` is a decimal string as stored (`Decimal(10,3)`), `unitPrice` a two-decimal money string.
- Line-item cost rate, internal notes, risk, margin, manual-price flag and tags are excluded.
- Quote `scopeNotes`, `terms` and `notes` are excluded from this slice; document prose stays in the app.
- Missing or foreign ID → `Record not found.`

## 5. Flag and discovery

`MCP_STUDIO_READS_ENABLED=1` registers the five tools. Any other value, or absence, leaves the catalog unchanged. Reuses the existing `finance:read` scope; a dedicated `studio:read` scope would require Clerk changes and is a separate decision.

After a flag change, reconnect the MCP client or reload it to refresh the catalog.

## 6. Error contract

- Validation failures return the tool's normal error text; unknown keys are rejected by strict schemas.
- Missing/foreign IDs and filters return `Record not found.` before any list query.
- Database errors are never echoed. The existing wrapper returns `Backoffice could not complete the operation.`

## 7. Tests

Extend `src/lib/mcp/finance.test.ts` with mocked Prisma `job`, `timeEntry` and `quote` delegates. Keep the existing tool-count assertions intact by leaving the flag off there.

| Case | Expected result |
|---|---|
| Flag absent / `true` | Five tools absent; base catalog count unchanged. |
| Flag `1` | Five tools listed with `readOnlyHint: true`. |
| Job list | Owned shape only; no `description`, contact name, email, phone or address; ownership predicate and ordering asserted. |
| Job detail | Returns `description`; foreign and missing IDs share `Record not found.` |
| Time list | Foreign job link redacts `jobId`/`jobName` but keeps the row; `rate` is a two-decimal string; date/job/project/billable filters asserted. |
| Time ranges | Reversed and >366-day ranges rejected before querying. |
| Quote list | Allowlist only; no `totalCost`, `costRate`, `internalNotes`, `riskLevel`, `marginPercent`, tags; both ownership paths asserted. |
| Quote detail | Sections and items in order; internal costing fields absent from the JSON. |
| Foreign filters | Foreign `projectId`/`jobId` filters return `Record not found.` and do not call the list query. |
| Caller-supplied `userId` | Rejected by the strict schema; no data query runs. |
| Tenant role | All five tools return `Finance access denied.` |
| Parity inventory | Every new tool appears exactly once in `docs/mcp-product-parity.md`. |

Run:

```sh
pnpm test src/lib/mcp/finance.test.ts
pnpm exec tsc --noEmit
pnpm exec eslint src/lib/mcp
pnpm run build:capabilities --check
git diff --check
```

## 8. Milestone B (not implemented): receipt attach/unlink

Hold a separate slice with its own SDD before implementation.

- Tools: `attach_receipt` and `unlink_receipt`, direct edits requiring `finance:write` behind `MCP_RECEIPT_LINKS_ENABLED=1`.
- Input: `receiptId` plus one or both of `transactionId` and `projectId`; `null` clears that link. At least one target required; both null is rejected.
- Ownership: receipt `userId = caller`; transaction `account.userId = caller`; project `workspace.userId = caller`.
- Locked states: a receipt already attached to an invoice line item (`INVOICED`) cannot be relinked. Never touch `status`, `ocrMarkdown`, `extractedData`, hashes, thumbnails or files.
- Idempotent: re-sending the same link is a success no-op. One receipt may carry a transaction link and a project link independently because they mean different things (reconciliation vs client billing).
- Tests must prove foreign IDs, invoice-locked receipts, and caller-supplied user IDs fail without writing.

## 9. Stop point

Implement Milestone A, run the checks above, update `docs/finance-mcp.md` and `docs/mcp-product-parity.md`, then stop and report. Do not deploy, do not flip the flag, and do not start Milestone B.
