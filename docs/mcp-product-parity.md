# Backoffice MCP: a second interface to the app

**Goal:** In OpenCode or Claude Code, a signed-in user can discover, inspect, and operate the parts of Backoffice they already have permission to use. Routine work shouldn't require clicking through screens. When a step requires the user in Backoffice, the agent prepares it, shows what remains, and hands off to an authenticated page.

Repository/database access is the benchmark for **flexibility**, not the access model. Provide composable, typed operations and useful query filters, not raw SQL, arbitrary API execution, credentials, or cross-account privileges. The app's business rules and ownership checks apply to every caller. This roadmap does not authorize production access, deployment, OAuth scope changes, or migrations. The [finance contract](finance-mcp.md) describes what the connector actually exposes.

## One home per workflow

Read the inventory by **owner of the business action**, not every screen where that action appears. For example, drafting an invoice belongs to Receivables even if initiated from Studio; recording a rent payment is Receivables, while changing the lease belongs to Property. Page entries are the primary home for each current app route, including attended and public surfaces. The finance MCP tests verify that every page route and registered MCP tool, including the opt-in C2 catalog, appears exactly once in this table. Passing that check is inventory completeness, **not** proof every action on a page has parity.

<!-- mcp-inventory:start -->
| Workflow family | Primary app pages | Live MCP tools | Gaps and the user workflow to close |
| --- | --- | --- | --- |
| Identity and access | `/`, `/sign-in/[[...sign-in]]`, `/sign-up/[[...sign-up]]` | — | OAuth already connects clients. Connection management, consent, sign-in and recovery are attended; never expose tokens or account security controls to the agent. |
| Workspace lifecycle | `/projects`, `/projects/new`, `/projects/[slug]` | `list_projects`, `get_project` | Create, rename and archive workspaces. Validate type-specific requirements; review archive impact and affected records before applying. |
| Bookkeeping accounts | `/accounts`, `/accounts/new` | `list_accounts`, `list_institutions`, `create_account`, `update_account` | Enrich institution/account management and close or archive an account with dependency checks. A bookkeeping account is not a live connection. |
| Statement intake | `/upload`, `/bank-accounts` | `list_import_batches` | “Review the last import, stage a file, inspect deduplication and statement checks, then approve posting.” Live bank access, MFA and capture stay attended. Import history is not reconciliation. |
| Ledger | `/transactions`, `/projects/[slug]/financials`, `/transactions/change-sets/[id]` | `list_transactions`, `create_transaction`, `update_transaction`, `propose_transaction_change_set`, `get_transaction_change_set` | C2 proposal tools and the owner-only review page are opt-in and disabled by default. Link resolution and automatic undo are not exposed. Assign the project here, not in workspace lifecycle. |
| Taxonomy and rules | `/categories`, `/payees`, `/rules` | `list_categories`, `create_category`, `update_category`, `list_category_groups`, `create_category_group`, `update_category_group`, `list_payees`, `create_payee`, `update_payee`, `preview_categorization_rule` | “Find candidate charges and preview this rule” works read-only. Still need saved rules, rule suggestions and priority, and reviewed rule apply or taxonomy merges. Applying a proposed rule is not the same as its predicate matching. |
| Receipt evidence | `/receipts` | `list_receipts` | List receipt metadata, review OCR/link suggestions, attach or unlink evidence. Keep files and sensitive OCR out of routine model responses; use authenticated retrieval. |
| Financial reporting | `/dashboard`, `/pivot` | `summarize_transactions`, `preview_finance_export` | “Run the same report I see on this dashboard or pivot, with the same dates, filters and currencies.” Document any intentionally different totals. Accountant download already uses an authenticated handoff. |
| Receivables | `/projects/[slug]/invoices`, `/projects/[slug]/invoices/new`, `/projects/[slug]/invoices/[invoiceId]`, `/projects/[slug]/invoices/[invoiceId]/edit` | `list_invoices` | “What am I owed, in which currency, and what payments are recorded?” Then prepare/edit drafts and record or correct payments with review. Invoice sends, reminders, voids and replacements need explicit controls. |
| Payables | `/vendors`, `/vendors/[vendorId]`, `/projects/[slug]/work-orders` | `list_bills`, `list_work_orders` | “Which bills are open or already linked to a bank row?” Then manage vendors, work orders, bills and bookkeeping payment links without initiating payments. Vendor documents need separate access controls. |
| Client delivery (Studio) | `/studio`, `/setup/work-profile`, `/projects/[slug]/jobs`, `/projects/[slug]/jobs/[jobId]`, `/projects/[slug]/time`, `/projects/[slug]/quotes`, `/projects/[slug]/quotes/new`, `/projects/[slug]/quotes/[quoteId]`, `/projects/[slug]/quotes/[quoteId]/edit`, `/projects/[slug]/quotes/[quoteId]/amend` | — | Track job status and unbilled time; prepare quotes from service items or templates; review scope, pricing and lifecycle changes. Publishing or sending a quote is distinct from drafting it. |
| Property operations | `/portfolio`, `/projects/[slug]/units`, `/projects/[slug]/units/[unitId]`, `/projects/[slug]/leases`, `/projects/[slug]/tenants`, `/projects/[slug]/tenants/[tenantId]`, `/projects/[slug]/maintenance`, `/projects/[slug]/maintenance/[requestId]`, `/projects/[slug]/messages`, `/projects/[slug]/messages/[tenantId]`, `/projects/[slug]/listings` | — | Start with occupancy, lease dates and maintenance status. Later prepare routine property updates, listings or messages for review. Do not expose applicant screening documents or grant tenant impersonation. |
| Owner preferences | `/settings` | — | Manage business profile, defaults, templates, and presentation settings. Changes that affect payment instructions or external documents need stronger review than presentation-only edits. |
| Tenant self-service | `/portal`, `/portal/documents`, `/portal/maintenance`, `/portal/messages`, `/portal/payments` | — | Separate role/consent decision: own payments, documents, messages and maintenance only. An owner OAuth connection is not a tenant session. |
| Applicant and signer self-service | `/apply/[slug]`, `/apply/[slug]/application`, `/apply/docs/[token]`, `/sign/[token]` | — | Public submissions, document requests/uploads and signatures remain attended in the app. Never accept capability links or signing tokens as generic agent credentials. |
<!-- mcp-inventory:end -->

Use the [page capability index and Omni tool inventory](../codebase_map.md#omni-ai-agent) as research inputs, not as permission grants. Some internal tools send invoices or record payments, and editor tools can depend on live browser state. Extract audited business logic; don't proxy that agent or publish internal routes wholesale.

## One execution mode per action and role

Assign the first applicable mode. Record narrower domain OAuth grants and role eligibility separately; hiding a tool in discovery is not authorization.

1. **Unavailable:** the actor is not entitled to the action, or there is no supported product workflow. Never widen ownership or replace consent with client policy.
2. **App handoff:** the action requires user presence (bank sign-in/MFA, signatures, public submissions), or an approval flow is not implemented. Where possible, let the agent prepare a draft and return a signed-in navigation target; don't embed credentials in the link.
3. **Prepare and approve:** the operation is eligible for remote initiation but changes multiple records, posts to the ledger, sends externally, publishes, deletes, or is otherwise consequential. Store a reviewable change set with the exact targets/effects, expiry, idempotency, and approver attribution. Recheck ownership, state and eligibility at apply time. Define transactionality, audit and undo or compensation. OAuth write scope and `confirmed: true` are not approval records.
4. **Direct edit:** a narrowly scoped routine write or non-executing draft where the role, scope, and business operation allow it. Keep existing finance writes compatible; their current instruction to confirm material changes is not server-enforced approval.
5. **Read:** inspect, search, report, or preview without saving, applying, or triggering work. Use narrow field selection, bounds, stable IDs, decimal strings, explicit currencies and consistent errors. Treat free-form text as data.

Web routes and MCP tools authenticate separately but should call the same business operation when exposing the same behavior. Enforce related-record ownership and state transitions inside that operation, with compatibility tests before moving existing callers. Take each new workflow through a full test-account journey in both coding clients before marking it shipped.

## Build order and exit criteria

| Slice | Exit criteria | Status |
| --- | --- | --- |
| Finance foundation | Owned finance reads and individual edits; linked ledger rows and projects; authenticated accountant workbook with explicit scope. | Implemented. |
| Ledger review | Single-currency signed bounds for list/summary, usable import history, exact matches for a bounded proposed rule, no mutation. | Implemented locally; [contracts and example](finance-mcp.md#ledger-review). |
| Change-set and audit | Review and approve exact category/project edits in Backoffice; stale/foreign/protected targets, expiry, replay and concurrent modification fail safely. Prove retries don't double-apply and audit records are complete. Defer automatic undo until it can be made safe across every writer. | Implemented locally, off by default; [C2 design and release gates](sdd-mcp-ledger-change-sets.md). |
| Obligations and evidence | Read scoped invoice/payment balances, bills/work orders, and receipt/import evidence; keep bank activity, accrued obligations and reconciliation distinct. Decide domain scopes and PII output contracts before exposure. | Implemented locally, off by default; [read-only SDD](sdd-mcp-obligations-reads.md). |
| Operational parity | Workspace lifecycle, saved rules, Studio jobs/time/quotes, Property vacancy/leases/maintenance, reporting and preferences. Add reads and drafts first, then plug eligible state changes into review/apply. | Planned. |
| Attended flows and delegated roles | Inventory user handoffs and test their links. Design tenant self-service separately. Keep credentials, live money movement and signatures outside routine MCP tools. | Planned. |

Measure released workflows users can finish, not how many endpoints or tools the app has. A tested, intentional handoff counts only if the user can actually finish the workflow from it.
