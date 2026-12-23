# SDD: Bank account management

**Proposed · 2026-12-23** · [Product requirements and acceptance cases](./prd-bank-account-management.md)

## 1. Keep Account as the only identity

Add `archivedAt DateTime?` to `Account` in [schema.prisma](../../prisma/schema.prisma) via a tracked nullable migration. `null` means active, archive sets server time, restore clears it. Existing accounts start active without a backfill. Reuse `id`, `userId`, `updatedAt` and the owner index. No status enum, `deletedAt`, new table, per-account counters or stored impact snapshot. Delete removes one unused row. Archive is reversible visibility, not a bank closure date.

Keep lifecycle functions together in `src/lib/accounts.ts` unless an existing shared module fits. Routes validate requests and call those functions. Do not introduce a repository layer, generic dependency engine, global Prisma filter or background cleanup job.

## 2. Two read policies, one write rule

| Purpose | Selection |
|---|---|
| Pick a destination for new money activity | Owned and `archivedAt: null`. Apply to new-entry, upload and bank-fetch choices, including saved import defaults. Clear a stale selection; never silently choose a replacement. |
| Resolve history, management or report scope | Owned, regardless of archive state. Include archived accounts in transaction filters, prior-year scope suggestions, explicit lookups, exports, reviews, balances and tax/statement calculations. Mark archived in interactive lists only. |

Preserve the all-owned default of `GET /api/accounts` and MCP `list_accounts`. Add archive information to account list serialization and MCP output validation; filter at destination callers. Keep lifecycle metadata out of report hashes and frozen payloads. Do not change scope arrays, period counts, snapshots or attestations. Existing permissions for corrections to historical rows still apply.

For **new ledger activity**, use one owner-scoped `requireActiveAccount(tx, userId, id)` check inside the writing transaction. Lock the account row before checking state; return the current name and currency where needed. Preserve existing period-gate-before-account lock order. Apply to:

- REST manual creation, MCP `createTransaction` in `src/lib/mcp/finance-data.ts`, and any change of transaction destination.
- Upload previews when a target is known, then the actual commit in `src/app/api/transactions/import/route.ts`. Extend its existing `FOR UPDATE` read; do not acquire a second lock. Recheck even for backdated rows.
- Bank session creation in `src/app/api/bank-import/sessions/route.ts`. Check and insert in the same transaction. Archive takes the same lock and refuses active sessions or `CAPTURED` work still awaiting resolution. Use existing session status/expiry handling; never delete a session to unblock archive.

Preview reads need no lock. A stale client gets `409 ACCOUNT_ARCHIVED` at commit and must restore or explicitly choose another destination. No worker-side connection redesign.

## 3. UI and API

Extend `src/components/bank-accounts/bank-accounts-client.tsx` with a row menu and one shared dialog. Use the existing Transactions view with an owner-validated ID filter; add an `accountId` URL parameter if necessary. Never fall back to all transactions for an invalid ID. Fetch impact only when Delete is chosen, not per list row. Refresh the list and invalidate the owner's assistant snapshot after a successful change.

One new route file, `src/app/api/accounts/[id]/route.ts`, using `authedRoute`, strict Zod schemas and owner-scoped lookups:

| Method | Contract |
|---|---|
| `GET` | Return the account label, `updatedAt` and nonzero blocker counts grouped for display. Empty blockers mean eligible at read time only. |
| `PATCH` | One of `{name}`, `{archived:true}`, `{archived:false}`, plus `expectedUpdatedAt`. Trim and validate names using the create limits. Only active accounts can be renamed. No mass assignment. |
| `DELETE` | Require `expectedUpdatedAt` from the review as a query parameter. Recheck ownership, version and all dependencies under lock. Return `204` only after commit. |

Unknown and unowned IDs both return `404`. Reject malformed input with `400`, stale versions with `412`, and dependencies or pending imports with `409` plus safe reasons. Failed checks never authorize deletion. Use the existing app error envelope. Log action, actor, account ID and outcome through existing application logging; omit banking details. This is operational logging, not a permanent audit ledger.

### Names are labels

In `src/lib/agent/finance-tools.ts`, compute totals and group by account ID, display the name, and request clarification for ambiguous single-account name lookups. Keep explicit multi-account queries possible. Never use a name as a unique key or require unique names.

Existing `accountName` rule predicates intentionally match text. Keep a short note beside the rename input: “Rules that match an account name may work differently on future imports.” Link to Rules. Show the same caveat in the MCP `update_account` description. Do not edit rules or recategorize transactions. Route MCP through the same rename function, retaining its existing input contract and owner checks. No new lifecycle MCP writes.

### MCP contract (A7)

Keep tool names, input schemas, pagination, OAuth scopes and tool count unchanged. No new archive filter: callers choosing a destination check `isActive` across pages. Update the tool descriptions and [finance contract](../finance-mcp.md) when the feature ships.

| Surface | Contract |
|---|---|
| `list_accounts`, `create_account`, `update_account` | Add `isActive: boolean` to the shared `account` output in `src/lib/mcp/output-schemas.ts`, consistent with projects. Select `archivedAt` in `finance-data.ts` and **destructure it out** in `serializeAccount`; derive `isActive` from `archivedAt === null`. Do not expose the raw timestamp or store another field. Keep `lastImportAt` ISO/null. |
| `create_transaction`, `update_account` | Check active state and write in the same transaction. Replace the separate ownership precheck and direct rename write. Map archive conflicts to the existing MCP tool-error format with “Restore this account in Bank Accounts first.” Missing and foreign IDs remain indistinguishable. Keep `finance:write` required. |
| History and reporting | Keep `requireOwnedAccount` ownership-only. Preserve `list_import_batches`, transaction reads and summaries, historical edits under existing guards, tax scope comparisons and accountant exports. Never filter an archived ID out of a currency lookup. |

Extend `serialization-contract.test.ts` for all three account outputs, including a mixed active/archived page. Exercise the registered tools with a cached ID before archive, after archive, after restore and after deletion of a separate unused account. Check read-only scope denial and same-name isolation. Verify strict client fixtures against the additive output field.

## 4. Delete only when unreferenced

`Transaction.account` currently cascades on deletion, `ImportBatch` restricts it, and several report references have no foreign key. A bare Prisma delete is unsafe. Use one explicit `accountBlockers(db, accountId)` function for both review and commit after verifying ownership. Check by exact ID, including array membership, not name or balance.

| Display category | Blocking records or evidence |
|---|---|
| Ledger | `Transaction` (any row, including zero amount). No need to traverse splits, bills or receipts once a transaction exists. |
| Imports | `ImportBatch`, `ImportStatementHeader`, `ImportProfile.accountId`, or a non-null `lastImportAt` when batch history is missing. |
| Bank activity | Any `BankImportSession`, including terminal sessions, `BankPlaybook`, `EncryptedCredential`, `SyncJob`. Bank-wide browser profiles and export playbooks are not account children and remain untouched. |
| Statements and reviews | `StatementPeriod`, `AccountBalanceAnchor`, and membership in `TaxClose.accountIds`, `FinancialStatementSet.accountIds` or `FinancialReview.accountIds`. |

Do not disclose foreign record details. Unexpected ownership mismatches block with a generic reason. No cascading cleanup, clearing defaults, removing scope members or deleting shared institutions. An account with only an old session can be archived.

**Concurrency contract:** take the existing period gate where required, then lock the owned `Account` row `FOR UPDATE`, compare `updatedAt`, recount blockers and delete only if empty in one transaction. Version checks alone miss child inserts. For references without foreign keys, every writer adding an ID must lock and verify the parent inside its own transaction before inserting or changing scope (sorted ID order for multiple accounts). Historical scope writers require ownership, not active status. A parent lock alone cannot protect an unchecked array write.

Before enabling DELETE, inventory those writers and verify the database's direct account foreign keys. Change destructive account-child cascades to `Restrict` in a tracked migration as a final backstop; update disposable fixture cleanup to remove children explicitly. Map a reference conflict to a refreshed blocked result. If any writer cannot participate, withhold DELETE rather than adding triggers or a parallel reference registry. Keep existing period-lock guards installed.

## 5. Verification and release order

1. **Identity and rename (A5):** test same-name accounts in one currency, filtered navigation, distinct assistant totals, unchanged rule definitions, cancelled rename and MCP parity.
2. **Archive (A3–A4):** rehearse the nullable migration on disposable Postgres. Deploy compatible readers and guarded writers before exposing the action. Compare historical totals, statement scope, tax-close readiness and export rows before/after archive and restore. Exercise stale upload, MCP entry, pending capture and the all-archived empty state.
3. **Delete (A1–A2, A6):** rehearse restrictive foreign keys and guards. Test each blocker independently, unknown/other-owner IDs, cancellation and delete of a pristine account. Race delete against import, bank session creation and saved scope creation using separate database connections, in both orders. Either the reference wins and deletion fails, or deletion wins and the writer fails. No lost activity or dangling IDs.

Update capability sidecars and generated capabilities with each UI change. Run focused Vitest and disposable-Postgres suites, `pnpm validate:sql` for changed raw queries, lint and build. Follow [migration guidance](../migrations.md). To roll back, withdraw mutation routes and menu actions together, keeping archive-aware readers, write guards, column and restrictive keys. Never roll back to an archive-blind writer while archived rows exist.
