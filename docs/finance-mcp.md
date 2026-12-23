# Backoffice Finance MCP

Backoffice exposes a remote Streamable HTTP MCP endpoint at `/mcp`. OpenCode and Claude Code discover named tools from that endpoint; there is no separate REST API or local MCP process to install. Tools operate on the signed-in user's Backoffice records.

Every tool advertises a human-readable title and strict input schema. Read tools also advertise an `outputSchema`; successful calls return the same JSON object in both a `text` content block and `structuredContent`, so typed clients can validate the result without reparsing prose. Read tools are annotated `readOnlyHint: true`; write tools remain destructive and require `finance:write`.

For writes without an advertised output schema (`apply_allocation`, `create_tax_close`, `create_financial_statement_set`, `update_financial_statement_set`), read the JSON in the text block. It includes the Step A aliases. Opaque financial statement preview sections retain their original shapes, including `scope.personalWorkspaceIds`; the aliases apply to declared DTO fields, not arbitrary embedded JSON.

`list_transactions` `search` is a case-insensitive **literal** substring match on the bank description. `%`, `_` and `\` are escaped and match themselves; they are not SQL `LIKE` wildcards. An explicit missing or foreign `accountId`, `payeeId`, `categoryId` or `projectId` filter returns `Record not found.` rather than a silent empty page, matching obligations, Studio and export. Default category IDs (`default-<userId>-...`) are accepted without a `Category` row. `list_categories` applies the same rule to `groupId`.

All tools are always published, including writes. A read-only token calling a write receives the OAuth `403` + `WWW-Authenticate` challenge naming `finance:write`, with an `error_description` pointing at the challenge instead of only saying "Insufficient scope" — reconnect with that scope to proceed. Tool descriptions also state the `finance:write` requirement. Per-call scope checks remain as defense in depth.

## Available tools

| Area | Read | Create / edit |
| --- | --- | --- |
| Accounts | List accounts (including archived) and available institutions; list recorded import batches for an account | Create a bookkeeping account; rename an active account |
| Projects | List projects and get one project by ID (ID, name, slug, type and active status only) | Not available in this release |
| Transactions | List and filter by date, account, category, payee, project, description or signed amount; summarize inflow, outflow and net by currency | Record or edit a manual transaction; change its category, payee, tags and notes |
| Ledger splits (opt-in; off by default) | Read one transaction's split lines and its `splitRevision` | Replace one transaction's split lines in a single write; a single line equal to the transaction amount unsplits |
| Ledger change sets (opt-in; off by default) | Check the status of one owned proposal | Propose bulk category/project edits; only the signed-in owner can apply them in Backoffice |
| Single-transaction property change (opt-in; off by default) | — | Preview one project set/clear; apply only by its preview ID after owner approval in the MCP conversation (elicitation) or in Backoffice |
| Categories and groups | List categories and category groups | Create and edit both, including a category's 1099-trackable tag |
| Categorization rules | Test a predicate; opt-in saved definitions and change simulation | Confirmed saved rule edits and separate reviewed historical category proposals (opt-in) |
| Payees | List payees | Create and edit payees, their default categories and 1099 payment-method disposition |
| Invoices (opt-in; off by default) | List owned invoice summaries with line-item total, non-voided payments, outstanding balance and an overdue flag | None |
| Bills and work orders (opt-in; off by default) | List owned bills and work orders with status, amounts, dates, vendor and owned bank-transaction link | None |
| Receipts (opt-in; off by default) | List owned receipt metadata and OCR presence only | None |
| Jobs, time and quotes (opt-in; off by default) | List owned jobs, time entries and quotes; read one job or quote with its sections and line items | None |
| Financial review handoff (opt-in; off by default) | List owned reviews, read one review with coverage and totals, read observed bank-record coverage for an explicit account/date scope or a review scope, and list audit receipts for a review | None; review writes stay attended in Backoffice |
| Accountant export | Preview an explicit account and date scope with totals, coverage and a download path | None; the workbook is downloaded from the authenticated app route |
| Tax intake (opt-in; off by default) | Read bookkeeping clues, saved answers and the next interview questions for a tax year | Replace or erase the year's intake after explicit user consent |
| Rental tax close (opt-in; off by default) | List closes, check period statuses, list in-scope transactions/snapshots, preview allocations/bridge/movements, export frozen snapshot | Create a close; replace allocation splits; persist movement matches; freeze handoff |

The transaction report uses inclusive UTC calendar dates, groups by currency without converting currencies, and includes transfers. It is not a profit, balance or net-worth report. Amounts are decimal strings (negative for expenses). Use list tools to resolve record IDs before writing. Omit a field to leave it unchanged; send `null` to clear an optional relationship or note.

Both `list_transactions` and `summarize_transactions` accept `projectId`: pass a project ID to select that project, pass `null` to select only transactions with no project, or omit it to include both. A transaction whose `projectId` points at another user's project still appears when no project filter is applied, but its `projectId` and `projectName` are returned as `null`; it does not count as unassigned under the `null` filter. Individual transaction responses (list, create and update) include `projectId` and `projectName`, both `null` when no owned project is linked. Summaries still return currency totals, not individual transactions or a per-project breakdown. `create_transaction` and `update_transaction` have no project-assignment field and must never be used to set, move, or clear a transaction's project — under either spelling (`projectId` or the deprecated `workspaceId`) and even when the owner confirms the exact edit in this conversation: HITL confirmation does not make those tools assignment-capable. Assign or clear a project only through the dedicated approved flows — `propose_transaction_change_set` for bulk edits (owner approval in Backoffice, or via MCP direct approval when enabled), `preview_transaction_property_change` / `apply_transaction_property_change` for one row (after elicitation or browser approval), and `propose_property_attribution` for suggestion-driven assignments (owner approval); split-line projects are set through `set_transaction_splits`.

**Project field names (Step A transition).** Examples and prose in this document use the canonical names `projectId`, `targetProjectId`, `personalProjectIds`, and `targetProjectIds`. Where a tool takes one of those fields, the deprecated legacy spelling (`workspaceId`, `targetWorkspaceId`, `personalWorkspaceIds`, or `targetWorkspaceIds`, respectively) is still accepted on input during this transition — use the canonical name in new calls. If both spellings are sent for the same field, identical values are accepted and collapsed to one (including both `null`, or identical arrays); any differing pair is rejected with `Conflicting assignment fields.` — that includes one spelling `null` and the other a non-null ID, and arrays that differ in any element, length, or order, so neither spelling takes precedence. Omitting both spellings leaves the field absent: it is **not** treated as `null` and keeps that tool's omitted-field meaning (no project filter, leave unchanged, list all, owner-level close, or tool default — as each tool's section states), while explicit `null` under either spelling is a deliberate clear/no-project value where the tool allows one. Tools that require a deliberate destination reject omission of both spellings: `preview_transaction_property_change` requires `projectId` as a string or `null`, and every `propose_property_attribution` assignment requires `targetProjectId`. On output during Step A, declared sites carry the canonical key alongside its legacy counterpart with an identical value — read the canonical key. Stored JSON keeps the names it was written with: sealed change-set payloads and receipts, frozen snapshots, issued-statement snapshot payloads, and other historical before/after or snapshot records are never rewritten by this alias handling and must be read as stored, and dynamic-key maps whose keys are project IDs by value (such as `ownerMap`, `propertyOwners`, and `customWeights`) are untouched. Removing the deprecated `workspace*` input aliases and legacy output keys is Step B, a separate future PR to be taken only after clients have moved to the canonical names; it is not part of this step, so until that later PR ships both spellings remain accepted on input and both keys may appear on output as described above.

`list_transactions` now includes rows linked to an invoice payment or bill, as well as rows linked to a project. Each **list item** adds `linkage: { invoicePayment, pendingInvoicePaymentSuggestion, bill }` with boolean flags. Flags report visible ownership-scoped evidence only: they are not edit eligibility, reconciliation, or proof that a bank row was matched. Invoice-payment and bill amounts are not added to bank amounts, and a linked row contributes to totals exactly once. Because previously excluded rows now appear in reads, historical totals from `summarize_transactions` may increase or decrease. Create and update responses keep their previous shape and do not include `linkage`.

`list_projects` accepts the usual `page` and `limit` plus an optional `isActive` boolean (omit it to include both active and inactive projects) and returns `{ items, nextPage }`, ordered by name and then ID. Each item is exactly `{ id, name, slug, type, isActive, accountingRole }` using the database project type and project accounting role. `get_project` accepts `{ id }` and returns the same shape; a missing or foreign ID returns `Record not found.`. `update_project` (`finance:write`) accepts `{ id, changes: { name?, isActive?, accountingRole? } }` (at least one change) and returns the updated project shape; confirm accounting-role changes with the owner before writing. Project queries are independent of transaction visibility and never return contacts, addresses, tenant data, or arbitrary nested records. Ownership always comes from the authenticated token, never from a caller-supplied user ID.

Edit protections are unchanged. A transaction with **any** invoice payment (including voided), **any** invoice-payment suggestion (including dismissed), or **any** bill link cannot be edited through the MCP; the update itself enforces this and returns `Record not found.` for foreign, protected, or missing IDs.

**Accounts and archiving.** `list_accounts` returns every owned account, including archived ones, ordered by name then ID, and there is no archive filter parameter — page through all results and check `isActive` on the caller side when choosing a destination. Each account item, from `list_accounts`, `create_account` and `update_account`, is exactly `{ id, name, type, currency, institutionSchemaId, lastImportAt, isActive }`, with `lastImportAt` an ISO timestamp or `null`. `isActive: false` means the account is archived in Bank Accounts; the archive timestamp itself is never exposed. Archiving is reversible visibility in the app, not evidence that a bank account closed or that a period had no activity. Archived accounts stay valid for history: `list_transactions`, `summarize_transactions`, `list_import_batches`, accountant exports and tax reads keep resolving them by ID. New entries do not: `create_transaction` against an archived account fails with `Restore this account in Bank Accounts first.`, while a missing or foreign account ID still returns `Record not found.` — the same ID works again after the owner restores the account. `create_account` (`finance:write`) creates an active account and returns the same shape. `update_account` (`finance:write`) only renames, only on active accounts, through the same shared rename path as the app; renaming does not touch currency, institution, history or saved rules, but rules that match on account name may work differently on future imports. Archive, restore and delete have no MCP tools and stay in Bank Accounts (`/bank-accounts`).

## Tax intake and memory

1. Start tax prep with `get_tax_intake({ taxYear })`. It inspects up to 25 owned accounts and 25 owned projects (including inactive projects if they fit), their ledger row counts in the UTC calendar year, and coarse property location where present. Truncation is explicit. Property locations and labels are stored metadata, not proof of ownership, residence, nexus, or filing duty. Review off-platform evidence and fiscal-year dates separately.
2. Interview in short rounds using `nextQuestions`. Separately identify each filer and activity, what changed, and potential national/federal, state/provincial and local obligations. Cover payroll and contractors, assets and inventory, foreign activity, accounting and evidence, tax payments and deadlines. Use `unknown` for a question the user cannot answer and `not_applicable` only when they confirm an optional dimension does not apply. Unknown answers remain visible for handoff; the next-question queue does not repeat them. A completed interview is not a readiness gate, tax opinion, or approval. Continue the separate read-only rental close or ledger assessment where appropriate.
3. If the user wants memory, show the exact non-sensitive summaries and statuses to retain or remove, then wait for explicit consent. `save_tax_intake` is a direct edit to **non-executing** intake memory; confirmation is a client conversation requirement, not an independent server approval record. Never save an inference or sensitive identifiers, account numbers, street addresses, credentials or documents. Pass the current `profile.revision` (or `null` for a new year) and the **entire** approved `answers` object. Omit answers to remove them; use `{}` with the current revision to erase that year. Reload and reconfirm after a stale revision, rather than retrying with a newer revision blindly.
4. The latest earlier saved year can suggest activities, entities and locations only. Ask what changed and explicitly reconfirm any reused detail for the target year. Annual obligations, dates, and records are never carried forward, and prior suggestions never fill a current answer automatically.

Profiles are owner-scoped in the Backoffice database and persist across sessions until changed or erased; they are not model memory. Erasing a year removes its live profile, not older years, existing conversations, or backups. Release prerequisites: apply the [additive DDL](sql/tax-intake-profile.sql) on an authorized database before enabling `MCP_TAX_INTAKE_ENABLED=1`; verify the test-account workflow and include `TaxIntakeProfile` in account-erasure operations. The intake flag is independent of `MCP_TAX_CLOSE_ENABLED`. No ledger rows, close approvals, or exports are changed by intake.

**Operator erasure:** For a verified account-erasure request, confirm the Clerk owner ID and database, revoke access, and let in-flight requests drain. In one transaction, run `DELETE FROM public."TaxIntakeProfile" WHERE "userId" = $1` and check `SELECT count(*) FROM public."TaxIntakeProfile" WHERE "userId" = $1` is zero, binding the same verified owner ID in both statements. Record completion without copying answers. Deleting a Clerk identity alone does not remove these rows. Follow the account-erasure policy for backup expiry and replay on restore.

## Saved categorization rules (opt-in)

Set `MCP_SAVED_RULES_ENABLED=1` after the [receipt migration](migrations.md).
The four primitives share the app's rule store. The client can compare,
recommend and explain rules using the returned definitions. Present findings
as current behavior, not proof of what ran at import time.

1. `list_categorization_rules({ ruleId?, active?, page?, limit? })` returns
   definitions and revisions in evaluation order. Only the first active match
   supplies actions; priority 1 precedes 99, with ID breaking ties.
2. `preview_rule_change({ change, scope? })` is read-only. For example:

   ```json
   {
     "change": {
       "op": "create",
       "draftId": "275a02e6-af97-4537-9023-804b360b3a68",
       "definition": {
         "name": "Hosting", "priority": 40, "isActive": true,
         "conditions": {"op": "and", "defs": [{"field": "description", "operator": "contains", "value": "ACME Hosting"}]},
         "categoryId": "owned-software-category"
       }
     }
   }
   ```

   For an edit, use `{op:"update",ruleId,expectedRevision,patch:{isActive:false}}`;
   for deletion use `op:"delete"` without a patch. An optional scope uses the
   ledger preview filters below. **Scope limits the simulation only**. A saved
   rule can affect any account. Import facts differ from stored transactions;
   in particular import suggestions use category, payee and project, and the
   import matcher starts with empty tags.
3. `apply_rule_change` additionally requires `MCP_DIRECT_APPROVAL_ENABLED=1`.
   After the owner confirms the exact preview, resend the same input with
   `previewHash`, `expiresAt` and a fresh UUID `requestId`. Reuse it only for
   identical retries. Re-preview and confirm again after expiry or drift.
   Otherwise use `/rules`. C2 `retire-due` removes receipts after 90 days;
   `erase-owner` includes them even when the flag is off.
4. `propose_saved_rule_run({ruleId,expectedRevision,scope,requestId})` requires
   the C2 change-set configuration. Only an active category-only rule that wins
   against all active rules can propose edits. Review the frozen transaction
   changes independently; saving or pausing a rule never rewrites history.

## Ledger review

- **Amount filters:** `list_transactions` and `summarize_transactions` accept `currency` (an uppercase three-letter code), and optional `amountMin` and `amountMax` as signed decimal strings. Bounds are inclusive: for example, `-50.00` to `-5.00` selects debits with magnitudes 5–50. Specify a currency with either bound; the filter applies to accounts in that currency without FX. Omitting both bounds preserves existing results, except when also specifying a currency filter.
- **Missing category IDs:** `categoryId: null` in either tool selects rows with no stored category ID. Some still have a legacy category label. To identify uncategorized matches using the accountant export definition, use `categoryState: "uncategorized"` in the rule preview instead.
- **Import history:** `list_import_batches({ accountId, page?, limit? })` returns `{ items, nextPage }` newest first (ID breaks ties). Items contain `id`, `accountId`, `createdAt` (UTC ISO timestamp), `rowCount` (recorded imported rows), and `skippedCount`. A foreign or missing account returns `Record not found.`. There are no filenames, raw rows, credentials, or bank-session details. Absence of batches or successful imports does not establish statement coverage or reconciliation.
- **Splits:** `list_transactions` rows include `splits[]` for split transactions (each line with `lineId`, signed `amount`, `categoryId`, owned `projectId`/`projectName`, `debtId`, `sortOrder` and `notes`). `summarize_transactions` applies `categoryId` and `projectId` filters per ledger line, so filtered totals match the statements, tax close and accountant export. `update_transaction` refuses category and amount edits on a split transaction; use `set_transaction_splits` below.

### Rule preview

`preview_categorization_rule` takes `dateFrom`, `dateTo` (inclusive UTC ISO days, at most 366 days), 1–50 distinct owned `accountIds`, optional `projectId` and amount filters as above, optional `categoryState`, and `conditions: { op, defs }`. Omitted `categoryState` includes all rows; `current` means the category is owned, `legacy` means no stored ID and a nonblank legacy label, and `uncategorized` covers blank labels with no ID or stored IDs that do not resolve as owned. A supplied project ID must be owned even if it has no rows; `null` means physically unassigned. Missing or foreign selected accounts or projects fail the entire request.

`op` is `and` or `or`; `defs` contains 1–10 `{ field, operator, value }` conditions. Supported combinations:

| Field | Operators | Value |
| --- | --- | --- |
| `description`, `payeeName`, `accountName`, `currency` | `contains`, `not_contains`, `equals`, `not_equals`, `starts_with`, `ends_with` | Nonempty text up to 200 characters; case-insensitive |
| `tag` | `contains`, `not_contains` | One tag up to 100 characters; case-insensitive exact membership |
| `amount` | `gt`, `gte`, `lt`, `lte`, `equals`, `not_equals` | Signed decimal string; requires `currency` in scope |

The response contains `{ scope, evaluatedCount, matchCount, examples, examplesTruncated, warning }`. Counts cover the entire selected set after the category filter. If more than 2,000 rows match the account/date/project/currency/amount scope **before** category and rule evaluation, the request fails without partial counts. Up to 20 matching examples (newest first, then ID) contain only transaction and account IDs, date, amount, currency, description clipped to 240 characters with a truncation flag, and category state. This is a read-only match preview, not a simulation of rule priority, edit eligibility, or changes that applying a rule would make.

```text
preview_categorization_rule({
  dateFrom: "2026-11-01", dateTo: "2026-11-30", accountIds: ["account_id"],
  currency: "EUR", amountMin: "-50.00", amountMax: "-5.00",
  categoryState: "uncategorized",
  conditions: { op: "and", defs: [{ field: "description", operator: "contains", value: "coffee" }] }
})
```

## Approved ledger change sets (C2)

With `CLOSE_VELOCITY_ENABLED=1`, `suggest_property_attribution` previews project assignments from memo and payee evidence and lists linked bills, invoice payments, and invoice suggestions as exceptions. With C2 also enabled, `propose_property_attribution` accepts a calendar year, a caller UUID, and up to 200 explicit `{ transactionId, targetProjectId }` assignments from that preview. It rechecks the suggestions and stores a grouped review under the existing C2 retention and idempotency policy. Keep the same UUID for an exact retry. Only the owner can approve the project-only change in a same-origin Backoffice browser session. No invoice matching runs, and a stale row rejects the whole batch. V1 category/project change sets keep their existing contract and 25-row limit.

Close Velocity also exposes `list_tax_warnings` (advisory, owner-scoped by year) and, with `MCP_TAX_CLOSE_ENABLED=1`, `preview_bulk_allocation` (read-only candidate groups, signed offsets, and exceptions for one owned close). The bulk allocation preview neither stores an approval intent nor edits allocations.

`propose_bulk_allocation` requires both flags and `finance:write`. After confirming the selection and any project-level filing owner overrides, pass `closeId`, a UUID `requestId`, and 1–200 distinct transaction IDs as `selection`. Filing owners resolve per project in this precedence: an optional call-time `ownerMap` by project ID, then the close's stored `propertyOwners` defaults (set via `create_tax_close`/`update_tax_close`), then the close's `filingOwner`. Pass `previewVersions` keyed by transaction ID to require that every selected candidate still matches its preview. A successful call only saves an intent and returns a relative `reviewPath`. Present that path to the owner. By default apply, discard and revert are browser-only; when `MCP_DIRECT_APPROVAL_ENABLED=1` is set, `get_bulk_allocation_batch` and `resolve_bulk_allocation_batch` also allow inspecting and applying, discarding or reverting a batch via MCP using its sealed `reviewVersion`.

- `preview_statement_roles` requires Close Velocity and Financial Statements. It estimates each category role’s impact on its own and reports locked-row counts. It never applies a role batch. When `MCP_DIRECT_APPROVAL_ENABLED=1` is set, `apply_statement_roles` applies 1–50 reviewed suggestions using each category’s `expectedUpdatedAt` and `expectedLockedRowCount`. Existing category tools still accept the same input; if a global change affects locked rows, confirmation takes place in Backoffice.
- **Optional MCP resolution (`MCP_DIRECT_APPROVAL_ENABLED=1`):** Off by default. When enabled, browser review stays available at every `reviewPath`, and MCP also exposes: `get_bulk_allocation_batch` / `resolve_bulk_allocation_batch` (bulk allocation batches), `get_transaction_change_set_review` / `resolve_transaction_change_set` (C2 change sets & property attribution), `apply_statement_roles` (statement role batches), and `discard_transaction_property_change` plus direct fallback (`channel: "mcp_direct"`) on `apply_transaction_property_change` when the client does not support MCP elicitation. All CAS, staleness, expiry, period-lock and ownership checks are identical to the browser actions.
- `get_deposit_rollforward` requires `DEPOSIT_LIFECYCLE_ENABLED=1`. It reports an owned lease’s year, currency, opening and closing balances, and event totals. Deposit evidence and mutations stay in the app.
- `get_period_lock` requires `PERIOD_LOCKS_ENABLED=1`. It reports the inclusive lock date, changed input groups for locked snapshots, and snapshots that cannot be compared. The tool never locks or unlocks. Existing database locks still enforce writes with the flag off.
- `preview_financial_statements` includes comparative P&L when the set selects prior YTD or prior full-year. Each column has its own evidence coverage status and unclassified amount. Prior periods do not add current-period blockers; empty coverage does not prove zero activity. The app records variance notes and issues packages.

1. Use `list_transactions` to identify the exact owned transaction IDs and `list_categories` or `list_projects` to resolve destinations. Rule-preview examples are not a complete selection or approval.
2. With `finance:read` and `finance:write`, call `propose_transaction_change_set` with one shared patch for 1–25 distinct explicit IDs. Omit a field to leave it unchanged; use `null` to clear it. An explicit category edit also clears the legacy category label. Project destinations must be active and owned. Missing, foreign, or protected rows reject the whole request; exact no-ops are counted but not written, and an all-no-op proposal is rejected.
3. Present the returned `reviewPath` on the configured Backoffice origin. Do not fetch or approve it for the user. The signed-in owner can see each before/after change, select **Approve and apply** or **Discard**, and view the terminal receipt. A stale or expired review applies nothing. Stale reviews can be discarded until expiry. The ledger writes and audit decision commit together; there is no automatic undo.
4. After the user acts, call `get_transaction_change_set({ id })` with `finance:read` to check the outcome. Both tools return only `{ id, status, selectedCount, changedCount, createdAt, expiresAt, resolvedAt, reviewPath }`. Status is `pending`, `applied`, `discarded`, or `expired`; a stale proposal remains `pending` until discarded or expired.

```text
propose_transaction_change_set({
  requestId: "f62067b0-d411-4867-88a9-619424be3bd6",
  transactionIds: ["transaction_id_1", "transaction_id_2"],
  changes: { categoryId: "travel_category_id", projectId: "project_a_id" }
})
```

Generate a new `requestId` UUID for a new intent. If the proposal request times out, retry the same normalized request with the same UUID to recover its ID/current status while the receipt is retained, even after expiry. Reusing the UUID for a different patch or different transaction IDs fails. Proposals expire after 30 minutes; an owner can create at most 30 in a rolling 24 hours. Expired and discarded snapshots are retained for 30 days from expiry or discard, and applied receipts for 12 months from approval. After that, the review link and status are unavailable; retrying the original request ID returns a retired error and does not create a proposal. If an in-app action times out, reload the review or check its status before trying again; do not create a replacement while the outcome is unknown. `confirmed`, OAuth consent, and knowledge of the review URL are not approval.

The feature requires `MCP_FINANCE_CHANGE_SETS_ENABLED=1` and a valid `MCP_RESOURCE_URL`. Leave it disabled outside a separately authorized release. The additive schema, operational retention/account-erasure setup, and live test-account verification are release gates. For local integration tests, use a **disposable** PostgreSQL database: apply the schema with `DIRECT_URL` explicitly set to that database, then run `LEDGER_CHANGE_SETS_TEST_DATABASE_URL=<same-url> pnpm test:ledger-postgres`. The test URL must use `127.0.0.1` or `[::1]`, an explicit port, and a database name ending in `_test`. The suite writes synthetic fixtures. See the [C2 SDD](specs/sdd-mcp-ledger-change-sets.md) for the contract and [C2 release review](c2-release-review.md) for the operations checklist.

## Single-transaction property reassignment (opt-in)

1. Use `list_transactions` to find the exact owned transaction ID and `list_projects` to resolve the destination (active, owned). Pass `projectId` as a project ID to set/move, or `null` to clear.
2. With `finance:read` and `finance:write`, call `preview_transaction_property_change({ transactionId, projectId })`. It rejects no-ops, inactive/foreign/missing targets, and any row with an invoice payment, invoice-payment suggestion, or bill link (including voided/dismissed) with `Record not found.` It stores a short-lived intent (10 minutes, single-use) and returns `{ intentId, expiresAt, before, after, transactionId, accountLabel, date, amount, currency, sideEffects, closeImpact, reviewPath }`. `sideEffects` is always `none: invoice matching is not run`. `closeImpact` lists owned DRAFT closes that include the row, with the active allocation's project(s); the allocation itself is unchanged, so the source row and the allocation may disagree after the move. Preview writes no ledger row.
3. Call `apply_transaction_property_change({ intentId })` with the same scopes. The server asks the owner directly — it never accepts a `confirmed` flag, a caller-supplied patch, or `finance:write` alone as approval:
   - If the client supports form elicitation, the server sends the exact before/after and an approve/decline choice through `elicitation/create`. `accept` with `approve` applies; `decline`/`cancel` writes nothing and returns `declined`/`cancelled` (the intent stays pending until expiry and is not consumed).
   - If the client cannot elicit, no prompt is shown and no write happens; the call returns `pending_approval` with the same preview context plus `sideEffects`/`closeImpact` and `reviewPath`. The owner approves there at `/transactions/property-changes/<intentId>` with a Clerk session (same Origin/no-store/digest rules as C2). Re-call apply (or reload the review page) to get the receipt: `status: applied` with the read-back `after`, `receiptId`, and `approvalChannel` (`mcp_elicitation` or `browser`).
4. Apply is atomic and narrowing: it re-checks the intent is pending/unexpired, re-resolves the target (owned, active, same name as at preview), recomputes the fingerprint of the transaction ID, account, `updatedAt`, date, amount, description and before-project, and writes only `projectId` via `updateMany` with `AND: [editableTransactionWhere(userId)]`. Any mismatch, rename, deactivation, or newly linked invoice/bill/suggestion rolls everything back and leaves the intent pending (`stale`). It never calls invoice matching and touches no allocation, payment, or suggestion. Expired (`410`) or already-resolved intents write nothing; replaying an applied intent returns the stored receipt. Correction is a new preview back to the receipt's `before.projectId`; there is no automatic undo.
```text
preview_transaction_property_change({ transactionId: "transaction_id", projectId: "project_id" })
apply_transaction_property_change({ intentId: "intent_uuid" })
```
The feature requires `MCP_FINANCE_PROPERTY_CHANGE_ENABLED=1`; the tools are absent when off, and the review page/action routes return `404` without touching the intent table. Both tools count toward the same 30-per-24h owner proposal quota as C2. The server records `approvalChannel` and the eliciting client name/version on the receipt but cannot prove a human answered the prompt — this narrow allowance covers only this one-row, side-effect-free, reversible move; bulk or consequential actions keep browser-session approval. For local integration tests, use a disposable PostgreSQL database (same guard as C2): apply the schema with `DIRECT_URL` set to it, then run `PROPERTY_CHANGES_TEST_DATABASE_URL=<same-url> pnpm test:property-postgres`. See the [property-change SDD](specs/sdd-mcp-transaction-property-reassignment.md).

## Ledger splits (opt-in)

These tools are **off by default** and require `LEDGER_SPLITS_ENABLED=1`; `set_transaction_splits` additionally requires `finance:write`. A transaction is split when it has 2–50 non-zero lines that sum to its amount exactly (mixed signs allowed); saving splits clears the parent's category and project, and every read surface expands the lines, so totals do not depend on the flag.

- `get_transaction_splits({ transactionId })` is read-only. It returns `{ transactionId, splitRevision, currency, amount, splits }` — each split has its `id`, `lineId` (`transactionId:splitId`), signed fixed-2 `amount`, and owned `categoryId`, `projectId`, `debtId`, `sortOrder` and `notes`. An unsplit transaction returns `splits: []`. A missing or foreign transaction returns `Record not found.`
- `set_transaction_splits({ transactionId, expectedSplitRevision, idempotencyKey, lines })` is owner-stated data entry: it replaces every line of one owned transaction in a single write. Pass the `splitRevision` from the latest read; the write increments it by one, and a stale revision returns the current revision and writes nothing. A retry that carries the pre-write revision with identical lines converges on the stored state instead of applying twice; `idempotencyKey` is the caller's audit label. Every line needs a non-zero signed `amount` decimal string, and `categoryId`, `projectId` and `debtId` must be owned (foreign ids return `Record not found.`). A single line equal to the transaction amount unsplits it and promotes that line's category and project back to the parent.
- Refusals: a matched movement leg cannot be split, a locked bookkeeping period blocks the write, and `update_transaction` refuses category and amount edits on a split transaction and points to the split editor. `list_transactions` returns the split lines as `splits[]` on the parent (see Ledger review).

```text
get_transaction_splits({ transactionId: "transaction_id" })

set_transaction_splits({
  transactionId: "transaction_id", expectedSplitRevision: 0, idempotencyKey: "splits-1",
  lines: [
    { amount: "1800.00", categoryId: "rent_category_id", projectId: "property_project_id" },
    { amount: "-200.00", categoryId: "repair_category_id", projectId: "property_project_id" }
  ]
})
```

### Debt payment splits (opt-in, with ledger splits)

These tools require `LEDGER_SPLITS_ENABLED=1`; the writes additionally require `finance:write`. They preview and propose statement-driven principal/interest splits for one owned debt from its payment rule and dated lender balances — the preview never invents a balance and refuses windows that do not reconcile, and a matched payment mentioning a lease refuses the preview (leases are not debt).

- `preview_debt_payment_splits({ debtId, excessAsPrincipal?, fixedSplits? })` is read-only. It returns the anchored window (principal paid `P`, payments `S`, interest `I = S − P`), per-payment principal/interest amounts with flags (for example `EXTRA_OR_ODD_PAYMENT`), any 1098 true-up, and totals as fixed-2 strings. When owner-stated `fixedSplits` (`{transactionId, principalCents, interestCents, escrowCents?}` per matched payment, summing exactly to each payment) are supplied, it runs in FIXED mode instead — no anchors or interest rate required — and payments carry `FIXED_OWNER_ENTERED`. `escrowCents` is the PITI escrow portion of a payment and is refused when the rule does not configure escrow.
- `propose_debt_payment_splits({ requestId, debtId, excessAsPrincipal?, fixedSplits? })` saves a stored proposal (anchored, or FIXED when `fixedSplits` are supplied) and returns its receipt (`summary` with `reviewPath`). It writes no ledger rows. Present the relative review path so the owner can approve it in Backoffice.
- `get_debt_payment_split_batch({ batchId })` and `resolve_debt_payment_split_batch({ batchId, reviewVersion, action })` require `MCP_DIRECT_APPROVAL_ENABLED=1` (besides the splits flag): inspect the sealed proposal with its staleness status, then apply or discard it with the review version. Confirm with the owner before resolving; browser review remains available. Applying writes each payment's split lines through the shared split core with per-payment revision CAS, all-or-nothing.

**PITI escrow (requires `DEBT_ESCROW_ENABLED=1` alongside `LEDGER_SPLITS_ENABLED=1`).** When a debt's payment rule configures escrow in the app (`FIXED_MONTHLY` scheduled escrow, or `PER_PAYMENT_OVERRIDE` per-payment amounts; the rule's `scheduledPaymentCents` then becomes the total PITI outflow), previews carve each payment's escrow out first (`0 ≤ escrow < payment`, override else scheduled), then anchor principal on the lender balances and take interest as the remainder — the Form 1098 true-up touches principal/interest only. Preview payments, window and totals carry an `escrow` amount, and an odd payment whose escrow differs from the scheduled total without an override is flagged `ESCROW_OR_PAYMENT_CHANGE`. With `DEBT_ESCROW_ENABLED` off the stored escrow config is inert and previews stay principal/interest only. Applying a batch writes one split-linked escrow `CONTRIBUTION` entry per escrow line, in the same transaction; re-splitting a payment through the generic split editor cascade-deletes its linked entry (the attribution view then surfaces any unrecorded cash), and only batch apply creates split-linked entries.

- `get_escrow_rollforward({ debtId, taxYear })` is read-only (both flags on). It returns the calendar-year reserve roll-forward — opening, increases, disbursements by kind (`tax`, `insurance`, `pmi`, `hoa`, `other`), refunds, signed adjustments, closing, `negativeClosing` and `entryCount` — as fixed-2 strings, including split-linked contributions. Recording escrow entries (servicer disbursements, opening balances, refunds, adjustments) stays app-only and attended; there is no MCP write for escrow entries.

## 1099 readiness (opt-in)

These tools are **off by default** and require `TAX_1099_ENABLED=1`; the two writes additionally require `finance:write`. The report is readiness only — "potentially reportable; the preparer determines" — and the agent never files, sends, or shares anything. Card/network payments are excluded into `excludedNetworkCents`; Zelle, ACH, checks and cash stay reportable.

- `preview_1099_readiness({ taxYear })` is read-only. It returns `{ taxYear, threshold, disclaimer, scopeSource, accountCount, rows, totals }` — each row has `vendorId`/`payeeId`/`label`, a `status` (`READY`, `MISSING_W9`, `MISSING_TIN`, `MISSING_ADDRESS`, `UNKNOWN_CLASSIFICATION`, `BELOW_THRESHOLD`, `EXEMPT`, `UNLINKED_PAYEE_REVIEW`), fixed-2 `total` and `excludedNetwork` amounts, line counts, and `tinStatus` (`PRESENT` | `MISSING` | null for unlinked rows). It never includes TIN digits, addresses, document names or URLs. A year whose threshold is not published (2028+) is refused. Published thresholds: 2025 $600, 2026 $2,000, 2027 $2,100 (IRS Rev. Proc. 2026-35 §.52).
- `link_payee_to_vendor({ payeeId, vendorId })` is owner-stated: link one owned payee to one owned vendor (`null` unlinks) so candidates resolve to that vendor. Missing or foreign ids return a not-found error.
- `update_vendor_tax_profile({ vendorId, taxClassification?, isAttorney?, is1099Trackable?, mailingAddress? })` is owner-stated: update one owned vendor's tax profile. There is deliberately no TIN field — TIN entry is app-only; at most `tinStatus` comes back.
- `list_vendors({ page?, limit? })` is read-only: owned vendors ordered by name with `taxClassification`, `isAttorney`, `is1099Trackable` and `tinStatus` (`PRESENT` | `MISSING`) — never TIN digits or mailing addresses. Use it to resolve a `vendorId` before linking a payee, updating a tax profile, or creating a direct bill.
- `get_vendor({ vendorId })` is read-only: one owned vendor's full tax profile (the `update_vendor_tax_profile` response shape, including `mailingAddress`). Missing or foreign ids return a not-found error.
- The always-on catalog carries the tags: `list_categories` returns `is1099Trackable` per category and `update_category` can toggle it (creating a category leaves the default `false`); `list_payees` returns `vendorId` and `networkDisposition` per payee, and `update_payee`/`create_payee` can set `networkDisposition` to `REPORTABLE` or `NETWORK` (`null` clears it back to inferring from the payment rail). Linking or unlinking a vendor stays with `link_payee_to_vendor`.

```text
preview_1099_readiness({ taxYear: 2026 })
list_vendors({})
get_vendor({ vendorId: "vendor_id" })
link_payee_to_vendor({ payeeId: "payee_id", vendorId: "vendor_id" })
update_vendor_tax_profile({ vendorId: "vendor_id", taxClassification: "LLC_SINGLE_MEMBER", mailingAddress: "123 Main St" })
```

## Accountant export

`preview_finance_export` is read-only. It requires `dateFrom` and `dateTo` as ISO days, 1–50 **distinct owned** `accountIds`, and an optional `projectId` (a string for one owned project, `null` for physically unassigned rows, or omitted for both). There is no implicit all-accounts export. The range must be nonreversed and at most 366 calendar days inclusive. Any unresolved account or project fails the entire request. The response is JSON text with `{ scope, generatedAt, rowCount, currencies, coverage, warnings, downloadPath }`; it never includes ledger rows or descriptions.

`currencies` contains, per currency, gross bank activity and **bank activity excluding categorized transfers** — the latter removes only rows whose resolved current or legacy category label is `Account transfer` after trimming and case normalization. Amounts are fixed-two-decimal strings. Transfers stay in the ledger. `coverage` includes every selected account, including accounts with zero rows, with `reconciliationStatus: 'not_verified'`. Warnings always state that statement coverage is unverified, transfers are identified only by category label, and preview/download query current data separately.

`downloadPath` is relative. Use the configured Backoffice app origin, such as `https://backoffice.cv`, to navigate to it. Do not fetch the workbook yourself or forward it to third parties.

The download route is `/api/finance/accountant-export`. It uses the app's Clerk **session** authentication, not MCP OAuth tokens, caller-supplied user IDs, or share links. It returns `401` without a session, `403` for tenant users, and the same `404` not-found response for foreign or missing selected accounts or projects. Ownership is verified again on every download. Supported query parameters are `dateFrom`, `dateTo`, repeated `accountId`, and either one `projectId` or `unassigned=true`; duplicate scalar parameters, unknown parameters, and mixed `projectId`/`unassigned` requests are rejected.

The `.xlsx` file is named `backoffice-accountant-YYYY-MM-DD-to-YYYY-MM-DD.xlsx` and contains seven tabs in order:

| Sheet | Contents |
| --- | --- |
| `Transactions` | One owned ledger row per line, with account, signed amount, description, owned project, resolved category/group/tax metadata, linkage flags and owned receipt count |
| `Summary` | Gross and categorized-transfer-excluded rollups per currency, plus gross totals by category within currency |
| `Category by Month` | Pivot: one row per category, one column per `YYYY-MM` month, signed net per cell plus row and column totals; one labelled block per currency |
| `Project by Category` | Pivot: one row per project (or `(Unassigned)`), one column per category, signed net per cell plus totals; one labelled block per currency |
| `Project by Month` | Pivot: one row per project (or `(Unassigned)`), one column per `YYYY-MM` month, signed net per cell plus totals; one labelled block per currency |
| `Coverage` | Requested scope, generation time, warnings and per-account row/date/import coverage; status remains `not_verified` |
| `Exceptions` | One row per transaction and code: `UNCATEGORIZED`, `CATEGORIZED_TRANSFER`, or `PENDING_INVOICE_MATCH`; header remains when empty |

The pivot tabs are computed from the same in-scope rows as `Transactions`, so they tie back to `Summary` exactly. Pivot cells are signed net amounts (inflow minus outflow) written as numbers, so a preparer can slice or cross-foot them further. Each currency renders as its own labelled block because amounts are never converted across currencies. Pivots inherit the row set as-is: categorized transfers, personal-tagged rows, and uncategorized rows are included, so read them alongside `Summary` and `Exceptions`.

The workbook is bank activity, not a profit report, tax return, or statement reconciliation. It does not add invoice, bill, or receipt amounts to bank amounts, does not include unlinked invoices or bills, does not convert currencies, and does not infer transfers, missing receipts, or matches. Transaction amounts are explicit text cells and strings are written as text, never formulas or links; pivot cells are numeric. Exports are bounded to 10,000 transactions; larger requests fail rather than truncate. No export record is saved, no job is queued, and nothing is emailed.

Example: preview 2025 for two owned accounts and one project:

```text
preview_finance_export({
  dateFrom: "2025-01-01",
  dateTo: "2025-12-31",
  accountIds: ["account_id_1", "account_id_2"],
  projectId: "project_id"
})
```

Then open the returned relative path on the Backoffice app origin to download the workbook.

## Accountant export read tool (opt-in)

`get_finance_export` is the read-only MCP view of the same computed workbook tables and is **off by default**; it requires `MCP_FINANCE_EXPORT_READS_ENABLED=1` and `finance:read`, and the tool is absent when off. It takes exactly the `preview_finance_export` scope and returns `{ scope, generatedAt, rowCount, currencies, categoryTotals, pivots, coverage, warnings, exceptions, downloadPath }` — the workbook's Summary, pivot, Coverage and Exceptions content, with pivot cells as fixed-two-decimal signed-net strings. `pivots` carries one table per sheet per currency with `rowKeys`, `columnKeys`, `cells`, row/column totals and the grand total.

It deliberately returns no raw ledger rows and no XLSX bytes: row detail stays behind the paginated `list_transactions` reads and the workbook file stays behind the session-authenticated download path, so a tool response never carries the full ledger or a binary blob. Enabling the tool does not change download authentication or make the file fetchable by an agent. Example:

```text
get_finance_export({
  dateFrom: "2025-01-01",
  dateTo: "2025-12-31",
  accountIds: ["account_id_1", "account_id_2"]
})
```

## Financial review handoff (opt-in; read-only)

These tools are **off by default** and require `MCP_REVIEW_HANDOFF_ENABLED=1`. They are read-only (`finance:read`), owner-scoped, and call the same review domain the app uses (`listReviews`, `reviewDetail`, `getObservedCoverage`); a missing or foreign review or account returns `Record not found.`. Review writes stay attended in Backoffice — the MCP never creates, patches, dispatches, or completes a review.

- `list_reviews({})` returns `{ accounts, reviews, suggested }`: owned accounts, owned reviews newest first (`id`, `periodStart`/`periodEnd` as `YYYY-MM-DD`, `periodLabel`, `accountIds`, `status`, `completedAt`, `updatedAt`), and the suggested next scope.
- `get_review({ reviewId })` (alias `id`) returns the review scope, `status`, `businessType`, `preparedVersion`, `canComplete`, open/deferred counts, `gapCount`, `coverage` (observed bank-record coverage, including statement-interval tiers when `STATEMENT_INTERVAL_COVERAGE_ENABLED=1`), per-currency `totals`, the `queue` (groups, exceptions, personal, already-categorized and undecided items), `categories`, audit `receipts`, `importBatchIds`, `features` and a relative `reviewPath` for the attended handoff. It never returns raw bank rows.
- `get_observed_coverage({ accountIds, periodStart, periodEnd })` or `get_observed_coverage({ reviewId })` returns `{ periodStart, periodEnd, accountIds, items, coverage }` per account: row counts, earliest/latest observed dates, latest overall date, `lastImportAt`, zero-row and trailing-gap flags, and the observed-coverage note. Observed dates come only from imported bank records; a zero-row or trailing gap is not proof of nonpayment and never reads as reconciliation.
  - In both `get_observed_coverage` and `get_review`, the `reconciled` coverage tier means bank reconciliation, owner attestation, or both. Check `get_close_status` for the relevant close to distinguish `reconciled` from `owner_attested` by account and month.
- `get_review_receipts({ reviewId, page?, limit? })` returns paged audit receipts (`items`, `receipts`, `nextPage`, `reviewId`), newest first, with action type, summary, target IDs, before/after state, reversal links and idempotency keys. Receipts are evidence of recorded decisions, not edit eligibility.

```text
list_reviews({})
get_review({ reviewId: "review_id" })
get_observed_coverage({ reviewId: "review_id" })
get_review_receipts({ reviewId: "review_id" })
```

## Rental tax close (opt-in)

These tools are **off by default** and require `MCP_TAX_CLOSE_ENABLED=1`. Read tools use `finance:read`; `create_tax_close`, `apply_allocation`, `freeze_tax_close`, `apply_movement_match`, `set_close_review_stage`, and `delete_tax_close` additionally require `finance:write`. All tools are owner-scoped; a missing or foreign project, account, or close returns `Record not found.` (or `Account is not in this close.`).

For a tax-prep or accountant-handoff request, clients should find the applicable close for the year and automatically run the read-only `preview_tax_close`. Ask for the top one or two evidence items before offering an export. If there is no applicable close, use read-only ledger tools to assess what's available and ask before creating a close. A rental assessment does not cover a full return.

- `list_tax_closes({})` returns `{ items, nextPage: null }` with owned closes newest first.
- `preview_tax_close({ closeId })` includes live `nextActions`, the priority statement account (ranked by ledger rows in account-months not marked reconciled), and a movement review summary. The latter scans for unclaimed exact opposite legs within five days and returns up to ten refund-labeled card credit examples, plus the full conflict count. These are evidence requests and review hints, not verified matches, reconciliation, or final approval.
- `get_close_review_progress({ closeId })` reads the saved checklist stage and counts without notes. Saved stage completion does not override live blockers. Statement evidence intake and final approval remain app-only.
- `get_tax_close_workflow({ closeId })` is the guided handoff view: saved checklist progress, live per-stage blockers derived from the books, readiness counts, and the prioritized `nextActions`. Use it instead of stitching `preview_tax_close` and `get_close_review_progress` together.
- `set_close_review_stage({ closeId, stage, reviewed, revision? })` marks one saved checklist stage reviewed or reopened. It refuses to review a stage that still has a live blocker for it or saved pending items, and rejects a stale `revision`; pass the revision returned by the last read or write. Use `get_tax_close_workflow` to see the live blockers first.
- `delete_tax_close({ closeId, force? })` permanently deletes one owned close and its dependent rows. It refuses when frozen snapshots exist unless `force: true`, because snapshots are immutable evidence. The app's close screen exposes the same action.
- `create_tax_close({ taxYear, projectId?, filingOwner?, accountIds })` creates one `DRAFT` close and seeds one `unverified` statement period per month per selected account (12 × accounts). `projectId` omitted or `null` means owner-level. It does not mutate the ledger and is not idempotent — repeating it creates a duplicate close.
- `get_close_status`, `preview_allocation`, `preview_tax_close`, `export_tax_close`, `list_close_transactions`, `propose_close_movements`, `list_close_snapshots`, and `get_statement_period_detail` are read-only. `list_close_transactions` takes `{ closeId, limit? }` (1–500, default 500) and returns `{ items, count, limit, truncated }` where `truncated` is true when the result hits the limit. `propose_close_movements` takes `{ closeId, windowDays? }` (1–60, default 5) and persists nothing. `apply_allocation` requires the `expectedRevision` from `preview_allocation` and an `idempotencyKey`; `freeze_tax_close` returns a snapshot ID and `downloadPath`.
- `apply_movement_match({ closeId, kind, fromTransactionId, toTransactionId, matchedCents, remainderCents?, idempotencyKey })` persists one transfer or card-settlement match. Legs must be owned, in-scope, opposite directions, in the tax year, with `remainderCents` equal to the larger leg's remainder and `kind` matching both legs' account types. A retry of the same legs and amounts returns the applied match; reusing a leg for a different match returns 409 and writes nothing. Until a stored unique key is added, idempotency is enforced by natural key (no schema change).

```text
list_tax_closes({})
create_tax_close({ taxYear: 2025, projectId: null, accountIds: ["account_id_1"] })
list_close_transactions({ closeId: "close_id", limit: 100 })
propose_close_movements({ closeId: "close_id", windowDays: 5 })
apply_movement_match({ closeId: "close_id", kind: "TRANSFER", fromTransactionId: "tx_out", toTransactionId: "tx_in", matchedCents: 50000, remainderCents: 0, idempotencyKey: "move-2025-001" })
get_tax_close_workflow({ closeId: "close_id" })
set_close_review_stage({ closeId: "close_id", stage: "scope", reviewed: true, revision: 1 })
delete_tax_close({ closeId: "close_id", force: false })
```

## Fixed assets and mileage (opt-in)

These tools require `PROPERTY_ACCOUNTING_ENABLED=1` (the same flag as `preview_overhead_proration`) and are not registered when it is off. Reads use `finance:read`; the two creates additionally require `finance:write`. All tools are owner-scoped; a missing or foreign asset returns `Record not found.`

- `list_fixed_assets({ projectId? })` returns `{ items, nextPage: null }` with owned register assets (class, method/convention, placed-in-service date, cost basis and §179/bonus in integer cents, prior accumulated depreciation, disposal status, posted-entry count). `projectId` omitted lists all; pass `null` for unassigned portfolio assets only.
- `preview_depreciation_schedule({ assetId })` returns the recommended MACRS schedule (remaining annual rows in cents, depreciable basis, prior carryover) with its disclaimer — *"Recommended schedule — preparer’s Form 4562 governs"* — plus the `MID_QUARTER_REQUIRED` >40% Q4-basis check over same-currency assets placed in the same year. Read-only; never present it as filing figures.
- `create_fixed_asset({ name, assetClass, placedInServiceDate, costBasisCents, … })` is **owner-stated onboarding only**: the figures must come from the owner’s prior Form 4562, confirmed with the owner first. The asset is stamped `provenance: OWNER_STATED`. It never promotes ledger lines, posts depreciation, records a disposal, or converts legacy items — those stay app-only on `/fixed-assets`.
- `list_mileage_trips({ projectId?, year?, vehicleLabel? })` returns `{ items, nextPage: null }` with logged trips (route, purpose, one-way miles as a decimal string, round-trip flag, vehicle label, `CONTEMPORANEOUS` vs `RECONSTRUCTED`).
- `summarize_mileage({ projectId?, year? })` returns the IRS standard-rate deduction bucketed per (property, rate period) — the Schedule E Line 6 figure source. Trip dates without a published IRS rate are rejected (fail closed).
- `create_mileage_trip({ date, origin, destination, purpose, miles, vehicleLabel, … })` is **owner-stated**: always stamped `provenance: OWNER_STATED` and `recordedAs: RECONSTRUCTED`, never contemporaneous. Confirm the trip with the owner first.

```text
list_fixed_assets({ projectId: "property_id" })
preview_depreciation_schedule({ assetId: "asset_id" })
create_fixed_asset({ name: "Boiler", assetClass: "RENTAL_PERSONAL_PROPERTY", placedInServiceDate: "2025-01-15", costBasisCents: 100000 })
list_mileage_trips({ year: 2025 })
summarize_mileage({ year: 2025 })
create_mileage_trip({ date: "2025-06-15", origin: "Office", destination: "Property", purpose: "Inspection", miles: "10.00", vehicleLabel: "Truck" })
```

## Obligations and evidence (opt-in)

These tools are **off by default** and require `MCP_OBLIGATIONS_READS_ENABLED=1`. The four reads use the existing `finance:read` scope and deny tenant users. They never add obligation amounts to bank totals, never infer reconciliation, and never return files, OCR text, thumbnails, hashes, document URLs, line items, notes, or contact details. Each list returns `{ items, nextPage, warnings }`.

| Tool | Returns |
| --- | --- |
| `list_invoices` | `id`, `invoiceNumber`, stored `status`, `issueDate`, `dueDate`, `currency`, `total`, `paid`, `outstanding`, `overdue`, an ownership-scoped `party` (`type`/`id`/display `name`), and owned `projectId` |
| `list_bills` | `id`, `billNumber`, `status`, `source` (`WORK_ORDER`, `MANUAL` or `EMAIL`), `amount`, dates, owned `workOrderId`/`projectId` (either may be `null` for direct bills), `vendorId`, vendor name, `overdue`, and a `transaction` link state |
| `create_direct_bill` | The created bill summary. Requires `finance:write`; see below |
| `list_work_orders` | `id`, `status`, owned `projectId`, `vendorId`, vendor name, `agreedCost`, schedule/completion dates, `createdAt` |
| `list_receipts` | `id`, `status`, `source` (`UPLOAD`, `EMAIL` or `CAPTURE`), `createdAt`, `sizeKb`, `mimeType`, `ocrPresent` boolean, owned link IDs, and link state |

`create_direct_bill({ vendorId, projectId, billNumber?, amount, issueDate, dueDate?, notes? })` creates a direct bill (payable evidence) for one owned vendor and project, with no work order. `amount` is a positive decimal string and the bill starts as `RECEIVED` with `source: "MANUAL"`. Bills never enter the P&L, tax close or cash flow. Missing or foreign vendor/project IDs return `Record not found.`

Ownership is enforced per record. Invoice ownership is the union of the client, lease, tenant and applicant paths; when more than one path is present, **every** present path must resolve to the caller, otherwise the record is excluded. Work-order bills require the parent work order, its project and the vendor to be owned; direct bills require an owned project and vendor. Receipts are owner-scoped; a linked transaction or invoice from another owner is reported as `{"state":"unavailable","id":null}` instead of exposing its ID.

`total` sums non-forgiven line items (`quantity × unitPrice`) and `paid` sums non-voided payments, using the same helper as the invoice screen. `outstanding = total − paid`; a `VOID` invoice reports `0.00` outstanding and is never overdue. An obligation is `overdue` only when it is past its due date (a record due today is not overdue) and still open. Bills and work orders have **no stored currency**, so they return `currency: null` and `currencyKnown: false` with a warning; their amounts must not be summed as a currency total. There is no aggregate, aging bucket, FX conversion, or portfolio total.

```text
list_invoices({ status: ["SENT", "PARTIAL"], dueTo: "2026-11-30", asOf: "2026-11-28" })
list_bills({ overdueOnly: true, asOf: "2026-11-28" })
list_receipts({ status: ["NEEDS_REVIEW", "READY"], hasOcr: true })
```

Invoice filters are `status`, `issueFrom`/`issueTo`, `dueFrom`/`dueTo`, `currency`, and `projectId`. Bills add `workOrderId`, `vendorId`, `paid`, and `overdueOnly`. Work orders use `status`, `projectId`, `vendorId`, and schedule/completion ranges. Receipts use `status`, `createdFrom`/`createdTo`, `hasOcr`, `transactionLinked`, and `invoiceLinked`. All use the standard `page`/`limit`; date ranges are inclusive UTC days and at most 366 days. A missing or foreign filter ID returns `Record not found.` rather than an empty list. See the [read-only obligations SDD](specs/sdd-mcp-obligations-reads.md) for the full contract, PII allowlist, and tests.

This release does **not** cover every Finance screen. Receipt file access, upload/attach and OCR-review workflows, general-purpose import/export or scheduled exports, live bank connections, the interactive dashboard and drag-and-drop pivot builder (the accountant export ships fixed pivot tabs, not a live pivot UI), project creation, and invoice creation or bill creation beyond `create_direct_bill` (work-order bills, bill edits and deletes stay in the app) are not exposed. Property and Freelance tools are out of scope. Manual MCP entries and C2 approvals do not trigger automatic invoice or receipt matching. The connector cannot initiate banking transfers or expose bank credentials. See the [parity inventory](mcp-product-parity.md) for planned workflows.

## Client delivery reads (opt-in, read-only)

These five tools are **off by default** and require `MCP_STUDIO_READS_ENABLED=1`. They are read-only and use the existing `finance:read` scope; tenant users are denied. Amounts are fixed-two-decimal strings, calendar dates are `YYYY-MM-DD` UTC, and audit timestamps are UTC ISO strings.

| Tool | Returns |
| --- | --- |
| `list_jobs` | `id`, `name`, `status`, `projectId`, `projectName`, `clientProfileId`, `clientName` (business name only), `budgetAmount`, `startDate`, `endDate`, `billingType`, `defaultRate`, `createdAt`, `updatedAt` |
| `get_job` | The list fields plus `description` |
| `list_time_entries` | `id`, `date`, `minutes`, `description`, `billable`, `rate`, `projectId`, `jobId`, `jobName`, `createdAt`, `updatedAt` |
| `list_quotes` | `id`, `quoteNumber`, `title`, `status`, `version`, `currency`, `validUntil`, `totalQuoted`, `sentAt`, `signedAt`, `isAmendment`, `jobId`, `jobName`, `clientProfileId`, `projectId`, `projectName`, `createdAt`, `updatedAt` |
| `get_quote` | The list fields plus ordered `sections` with client-facing line items (`description`, `quantity`, `unit`, `unitPrice`, `isOptional`) |

Ownership comes from the token. Jobs require their client profile's project to belong to the caller. Quotes require **both** the job and the client profile to resolve to the caller, so a disagreement fails closed. Time entries require their own `userId` and project owner. A time entry linked to another owner's job stays visible but returns `jobId` and `jobName` as `null`.

`list_jobs` filters on `status` and `projectId`; `list_time_entries` on inclusive UTC `dateFrom`/`dateTo` (at most 366 days), `jobId`, `projectId` and `billable`; `list_quotes` on `status`, `jobId`, `projectId` and `currency`. A missing or foreign filter ID returns `Record not found.`.

Excluded by design: contact names, emails, phones and addresses; job and quote free-text notes (`description` is available on `get_job`, while quote `scopeNotes`, `terms` and `notes` stay in the app); all internal quote costing and margin fields (`totalCost`, `costRate`, `internalNotes`, `riskLevel`, `marginPercent`, `priceManual`, margin tags); files, PDFs, signing, sending, invoicing and every write. Time entries have no invoice link, so these tools cannot report “unbilled” time.

```text
list_jobs({ status: ["ACTIVE"], projectId: "project_id" })
list_time_entries({ dateFrom: "2026-11-01", dateTo: "2026-11-30", jobId: "job_id", billable: true })
list_quotes({ status: ["SENT"], projectId: "project_id", currency: "EUR" })
get_quote({ id: "quote_id" })
```

## Enable the server (operator)

1. In the intended Clerk instance, add an MCP server under **Agents → MCP servers** with the exact public URL (for example, `https://backoffice.cv/mcp`). Use a development instance and `http://localhost:3000/mcp` for local testing. Ensure that Clerk issues OAuth tokens with an audience. Keep PKCE enabled.
2. Create the Clerk OAuth custom scopes `finance:read` and `finance:write`. Allow them for the intended OAuth clients and advertise them in Clerk. Set `finance:read` as the relevant default for dynamic clients. Use [CIMD](https://clerk.com/docs/guides/configure/auth-strategies/oauth/client-id-metadata-documents) where possible, or follow the client's instructions for a pre-registered OAuth application if needed. Do not enable public dynamic registration just to troubleshoot sign-in.
3. Fly.io sets `MCP_RESOURCE_URL=https://backoffice.cv/mcp` in `fly.toml` when deployed. For other environments, set `MCP_RESOURCE_URL` to the **same exact URL** registered for that environment, including `/mcp` and no trailing slash. Leave it unset to disable the connector. The issuer is derived from the existing Clerk publishable key; the production connector requires `https://clerk.backoffice.cv`. The existing Clerk server secret stays on the server. The existing catalog needs no new table; opt-in C2 requires the additive schema and a separate release decision.
4. Verify that an anonymous request to `/mcp` gets `401` with a `WWW-Authenticate` challenge (not a redirect), and that `/.well-known/oauth-protected-resource/mcp` advertises the expected resource and scopes. Then use a test account to connect from each client, list accounts, try a write with only read permission, approve write consent, and check that the test entry appears in the Backoffice UI.

For a disposable app that cannot touch production data or production Clerk settings, follow the [staging preview runbook](staging-mcp-preview.md).

### OAuth verification tests

Run `pnpm test src/lib/mcp/finance.test.ts` for metadata, Clerk SDK verification of signed test JWTs, opaque-token checks, rejected credentials, and concurrent user isolation. The HTTP handler uses the installed MCP SDK's per-request stateless lifecycle.

To exercise **real Clerk browser sign-in** without a model client, register a public OAuth test client in production Clerk with **Require PKCE**, scope `finance:read`, and redirect URI `http://127.0.0.1:42819/callback`. Once the endpoint is deployed, run `MCP_SMOKE_CLIENT_ID=<public-client-id> node scripts/smoke-finance-mcp-oauth.mjs` and open its consent link. It verifies discovery and calls `list_accounts` sequentially and concurrently. It does not save tokens, print account data, or modify records.

## Connect a client

Replace the example URL with the deployment's configured URL.

**OpenCode V2**

```sh
opencode mcp add backoffice --url https://backoffice.cv/mcp
opencode mcp list
```

Open `/mcps` in OpenCode and sign in. Write tools are always listed; calling one without `finance:write` returns a `403` challenge naming that scope, which triggers re-auth with the additional scope. To get writes immediately, request both scopes up front using `oauth.scope: "finance:read finance:write"` in the `mcp.servers.backoffice` settings and reconnect. Do not add the write scope to a connection that only needs reads.

**Claude Code**

```sh
claude mcp add --transport http backoffice https://backoffice.cv/mcp
claude mcp list
```

Open `/mcp` in Claude Code to sign in. If a write requires additional permissions, return to `/mcp` to grant them. Review the exact record and proposed changes before approving an agent write. The coding client and its model provider may receive tool results; only connect clients you trust with your financial data.

Example prompts:

- “List my Backoffice accounts and show November inflows and outflows by currency.”
- “List my active projects, then show November transactions for Main Street with any invoice or bill linkage.”
- “Preview my 2025 accountant export for my two business accounts, then give me the Backoffice download link.”
- “Show the latest import batches for my EUR account, then preview which uncategorized debits last month match a coffee rule. Don't change anything.”
- “Find transactions with ‘coffee’ in the description last month. Show me the IDs and proposed category changes before editing anything.”
