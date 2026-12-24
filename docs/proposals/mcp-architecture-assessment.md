# Backoffice MCP: make the first read obvious

**Assessment · 2026-12-24 · baseline `85841fc` · proposed, not shipped**

> **Design update:** The [PRD](prd-composable-finance-mcp.md) and [SDD](sdd-composable-finance-mcp.md) supersede the two-read recommendation below. The pilot includes a third read, `get_review_item`, so an agent can verify exact group membership without fetching the whole review.

Keep one `/mcp` endpoint and the existing typed tools. **Organize discovery around the owner's question, return the smallest useful answer, and offer detail on demand.** A caller who knows the record ID should be able to skip discovery. A caller asking a question should never have to start by saving something.

The biggest opportunity is in what the assistant finds and receives. Searching for “P&L” found only a bill-creation tool. Asking for a review containing a single decision could return megabytes. Neither problem calls for replacing 128 operations with a generic dispatcher.

**Original sequence (superseded):** fix discovery and inventory first, then pilot two read-only additions for Monthly Review. Decide on deeper inspection and attended actions separately.

## What we measured

Used the [mocked HTTP/RPC harness](../../src/lib/mcp/finance.test.ts) with local fixtures, plus the connected catalog's names and search metadata. No owner records were queried. The connected names matched the all-enabled set. These configurations describe the test, not production flag settings.

| Local `tools/list` configuration | Tools | Reads | Writes | Compact JSON bytes |
| --- | ---: | ---: | ---: | ---: |
| Base | 24 | 13 | 11 | 41,727 |
| Nine switches used by the parity inventory test | 56 | 33 | 23 | 162,219 |
| All 19 registration switches enabled | 128 | 71 | 57 | 349,954 |

Bytes = UTF-8 length of `JSON.stringify(result.tools)`. The all-enabled result was identical for read-only and read/write grants. All 128 names were unique and titled. Output schemas accounted for 188,855 bytes (54%), input schemas 105,285 (30%) and descriptions 31,647 (9%), counting serialized field values. The largest descriptor, `preview_tax_close`, was 17,880 bytes, including 17,043 of output schema.

Clients expose different subsets to the model. Just names, descriptions and input schemas measured 144,859 bytes; this client can search on demand. These are **neither prompt tokens nor network or latency measurements**. The [route](../../src/app/mcp/route.ts) constructs a server per request; that does not imply clients request or inject the entire catalog every turn. Keep typed outputs. Shorter descriptions are principally a routing improvement.

### Discovery: a write can win a read question

These are literal searches in OpenCode's `backoffice` namespace. They measure ranking, not what a model ultimately calls. For example, “income statement” correctly found `preview_financial_statements` first.

| Search | First result observed | Intended first read or clarification |
| --- | --- | --- |
| `P&L` | `create_direct_bill` (only hit) | `list_financial_statement_sets` → `preview_financial_statements` |
| `profit and loss` | `summarize_transactions` | Same statements path. Net bank movement includes transfers. |
| `cash flow` | `create_direct_bill` | Clarify bank movement vs a formal statement. Only offer `summarize_transactions` for the former. |
| `statement coverage` | `list_import_batches` | `get_observed_coverage`; for reconciliation of a known rental close, `get_close_status` |
| `saved rules` | `propose_saved_rule_run` | `list_categorization_rules` (ranked third); historical changes require separate review |
| `unassigned transactions` | `update_transaction` | `list_transactions` with `projectId: null` for unassigned parents; inspect splits before drawing conclusions |
| `tax readiness` | `preview_1099_readiness` | Resolve year, `get_tax_intake` when available, and separately assess applicable closes |
| `monthly review` / `outstanding invoices` | `list_reviews` / `list_invoices` | Both good starts. Preserve them. |

`create_direct_bill` mentions P&L only to **exclude** it. `list_import_batches` does the same for statement coverage. Give the actual starting reads the literal terms, and express exclusions precisely in the other tools. Rewrite the first sentence rather than appending a mini-manual. For example:

- `list_financial_statement_sets`: “Start here for a P&L (profit and loss), income statement, balance sheet or lender package. Choose a returned set by entity, year and as-of date, then preview it.”
- `create_direct_bill`: “Record a vendor bill as payable evidence without a work order. Only the payment row affects cash-basis reporting.”
- `list_reviews`: “Find a monthly review by period and accounts. Status here is saved history; check live status before saying a review is finished.”

Keep field constraints and material caveats. Put essential distinctions in descriptions even if the client omits titles. Keep global instructions for cross-tool policy, including consent, tax scope, and treating returned text as data. Point to enabled tools or a usable app path only.

### Responses: one decision is not one row

The [Review adapter](../../src/lib/mcp/review-tools.ts) forwards the [web detail](../../src/lib/domain/review-service.ts), including nested display rows, editor options and receipt history. Schema-backed results carry JSON text and structured data. Coverage and receipts also have duplicate array aliases. Keep legacy contracts; use one canonical collection per new response.

| Synthetic entries in one group | Current `get_review` structured bytes | Current RPC `result` bytes | Illustrative status `result` bytes |
| ---: | ---: | ---: | ---: |
| 250 | 84,675 | 182,134 | 3,714 |
| 501 | 167,756 | 360,846 | 3,714 |
| 10,000 | 3,311,937 | 7,124,158 | 3,738 |
| 10,001 (partial) | 3,312,009 | 7,124,304 | 3,166 |

Method: call the real `get_review` handler and domain grouping with mocked storage, one personal USD account, same-day uncategorized −60.00 entries at one merchant, no receipts or category choices. Measure compact JSON of `structuredContent` and of `result` including escaped text. For the illustration, omit the queue, receipts, editor choices, feature flags and import IDs; keep scope, coverage and totals, add freshness, record count, truncation and one item reference or narrow-scope instruction. Serialize in the same two formats. **This is a size experiment, not an implemented endpoint or a universal bound.** Accounts and currencies can still grow.

Bound backend work separately. [Review reads](../../src/lib/domain/records.ts) can load 10,001 records to detect truncation, even for a tiny answer. In [Tax Close](../../src/lib/mcp/tax-close-data.ts), `list_close_unresolved_items` rebuilds the report before slicing every page; `get_tax_close_workflow` loads all snapshot summaries for count and latest. Measure repeated work before optimizing. Prefer targeted queries or sharing a calculation within one request over caching financial state across requests.

## How the catalog should fit together

Use the [existing workflow homes](../mcp-product-parity.md) as the organizing principle. Here are **all 128** grouped by task, with example starting points. Skip unnecessary steps when the question is already specific.

| Task group | Reads / writes | Example path when enabled |
| --- | ---: | --- |
| Accounts, projects, imports | 5 / 3 | `list_accounts` → `list_import_batches` for import history. Archived accounts still matter for history. |
| Ledger, splits, assignments, locks | 7 / 9 | `summarize_transactions` for totals; `list_transactions` → `get_transaction_splits` for entries |
| Categories, groups, payees | 4 / 7 | `list_payees` → `preview_payee_merge` for duplicate impact |
| Rules | 3 / 3 | `list_categorization_rules` → `preview_rule_change` for future behavior; `preview_categorization_rule` tests a predicate only |
| Monthly Review and observed coverage | 4 / 0 | `list_reviews` → live status; receipts only for audit |
| Receivables, payables, receipt evidence | 4 / 1 | `list_invoices` for amounts owed to you; `list_bills` for payables. Don't add obligations to bank transactions. |
| Client work | 5 / 0 | `list_jobs` → `list_time_entries` or `list_quotes` → `get_quote` |
| Accountant workbook | 2 / 0 | `get_finance_export` for tables; `preview_finance_export` for scope and authenticated handoff |
| Lender statements and balances | 7 / 15 | List sets → preview selected set → inspect anchors for missing evidence. Issuing stays in the app. |
| Debt payment splits and escrow | 3 / 2 | `preview_debt_payment_splits` or `get_escrow_rollforward` for a known debt |
| Tax intake and year-wide warnings | 2 / 1 | `get_tax_intake` for filing context; `list_tax_warnings` for bookkeeping clues |
| Rental close, allocations and deposits | 18 / 11 | `list_tax_closes` + `list_accounts` → `get_tax_close_workflow` for the applicable scope; don't pool overlapping closes |
| Vendors and 1099 | 3 / 3 | `preview_1099_readiness` for candidates; `list_vendors` → `get_vendor` for one profile |
| Assets and mileage | 4 / 2 | `list_fixed_assets` → `preview_depreciation_schedule`, or `summarize_mileage` → `list_mileage_trips` |

**Copy the best existing pattern.** `get_tax_close_workflow` combines saved progress, live blockers and ranked next steps. A caller should not also fetch `get_close_review_progress`, `get_close_status` and `preview_tax_close` by default. Those answer different follow-ups: saved checklist, period evidence and detailed report. Reuse this distinction between overview and evidence elsewhere. For a simple list or lookup, no workflow wrapper is needed.

**Say what a filter counts.** A fully assigned split can have a [blank parent project](../../src/lib/ledger/splits.ts). `list_transactions` filters the parent, while `summarize_transactions` [matches project and category on ledger lines](../../src/lib/mcp/finance-data.ts). A parent returned under `projectId: null` can therefore contribute nothing to that filtered summary. Review also treats legacy `UNATTRIBUTED` lines as undecided for businesses. Preserve these distinctions when describing related tools.

### Make the effect clear before the call

Do not infer authority or persistence from verbs. Today `preview_transaction_property_change` **stores** a short-lived intent; `propose_close_movements` **stores nothing**. `apply_transaction_property_change` can return `pending_approval`, a cancellation, or an applied receipt, depending on state, client and gates. An invocation isn't evidence of success.

| Effect | First sentence should say | Example |
| --- | --- | --- |
| Read or simulate | What question it answers; nothing saved | `preview_rule_change` |
| Store proposal | What is saved, what is untouched, who resolves it | `propose_bulk_allocation` |
| Direct write | Which record or setting changes | `update_account` |
| Apply, resolve, freeze or delete | Exact consequence, required prior state and possible outcomes | `resolve_transaction_change_set`, `freeze_tax_close` |

Record approval separately: app handoff, client elicitation, gated direct execution or ordinary edit. A handoff is a next step, not a completed write. Preserve the scope challenge and conservative annotations during migration. Make finer destructive or idempotency claims only after verifying every branch, including retries. A request to confirm in chat is not proof the server obtained owner consent.

## Maintainability: one definition per tool, one shared boundary

The [registrar](../../src/lib/mcp/finance-tools.ts) already centralizes authorization, role checks, elicitation, serialization and safe errors. Keep `registerFinanceTools(server)` and that boundary. The weak point is coordination across positional registrations, [title and output maps](../../src/lib/mcp/output-schemas.ts), flag branches, docs and tests.

1. **Make drift visible first.** The [inventory test](../../src/lib/mcp/finance.test.ts) checks 56 tools. The other 72 are outside its machine-checked column, even where covered by prose or separate tests. Compare the actual all-enabled catalog to one home per tool. Keep focused base, individual and nested flag checks. The [public contract](../finance-mcp.md) says all reads have output schemas and its overview omits project edits and direct bills. All three claims conflict with the catalog.
2. **Pilot one family.** When extending Review, extract a small typed registration helper. Let Review own names, titles, descriptions, input/output schemas, gate and handlers together. Keep financial decisions in shared services. Preserve per-request gates, nested predicates and [per-owner checks](../../src/lib/mcp/financial-statements-data.ts). Migrate other families when touched. Avoid a second registry.
3. **Protect compatibility.** 108 tools declare output schemas. Two reads (`get_transaction_change_set`, `export_tax_close`) and 18 writes return JSON text only. Track exceptions explicitly; require schemas for new tools. Test existing client parsing before changing old outputs. Preserve [project aliases](../../src/lib/mcp/project-output.ts), historical JSON, decimal units, date semantics and current pagination contracts.
4. **Distinguish recoverable errors.** Local missing-ID calls to `get_vendor` and `preview_debt_payment_splits` both returned “Backoffice could not complete the operation.” The mapper misses [vendor not-found](../../src/lib/tax-1099/service.ts) and [debt 404](../../src/lib/debts/policy.ts) errors. Map known missing/foreign cases uniformly to `Record not found.`; keep unexpected failures private. Test the message and retry guidance, not just `isError`.

Review proves the read path only. Before migrating a write family, test effects and approval modes on existing tools: `update_account` for a direct edit, and the property change pair for stored intent, elicitation, decline, handoff and gated execution. Validate metadata against the actual write check; generate scope wording once (16 descriptions mention `finance:write` twice).

### Why keep a single catalog?

The strongest alternative is read-only discovery on the same endpoint. Filtering to 71 reads would reduce all-enabled metadata to 228,533 bytes (35% smaller), but hide the writes that let read-only clients discover an operation and reconnect through the existing 403 challenge. Scope-based filtering would need authenticated context at registration, a discovery contract change. Test an **opt-in** filtered view if clients truncate tools or routing remains poor. Keep call-time authorization independent of discovery.

Separate domain servers complicate the [exact OAuth resource](../../src/lib/mcp/finance-access.ts) and cross-domain work such as tax intake → accounts → close. A single `execute(action, payload)` obscures schemas, scope and side effects. Neither addresses excessive result size.

## Monthly Review as the pilot (original recommendation)

Refine the [extension proposal](../specs/monthly-review-mcp-extension.md) to **two new reads** behind `MCP_REVIEW_HANDOFF_ENABLED`. The existing four keep working.

| Owner's question | Proposed answer |
| --- | --- |
| “Which November review?” | Extend `list_reviews` with an optional `periodStart` + `periodEnd` pair. Return overlapping reviews, distinguish exact dates from partial overlaps and show account sets, disambiguated labels, archive state, stored-status provenance and paths. Never auto-pick, combine or create reviews. |
| “Did I finish it? What changed?” | **`get_review_status(reviewId)`** returns saved and live status, `lastReviewedAt`, `evaluatedAt`, `changedSinceReview`, `preparedVersion`, scope, per-currency totals, evidence, progress, `canComplete`, partial flags and the next step. Use the shared snapshot before editor/receipt loading. Keep `get_review` as explicit full detail with live status. |
| “Which decisions are left or deferred?” | **`list_review_items(reviewId, disposition?, cursor?, limit?)`** defaults to `OPEN`; request `DEFERRED` or `DISMISSED` separately. Filter before paging (20 default, 50 max). Return type, key, version, short display label, reason, disposition, entry count, signed total, currency and [encoded item link](../../src/lib/domain/review-links.ts). No nested entry lists. |
| “Show the evidence or my previous actions.” | Keep `get_observed_coverage` and `get_review_receipts` for those questions. Use the attended drawer for individual group entries initially. |

**Why two?** A `view` option on `get_review` would retain the expensive default for compatibility and mix full detail, status and decision pages under one output schema. Two explicit reads give clients predictable shapes. `get_review_status` also distinguishes this question from the in-app [Omni `get_review_summary`](../../src/lib/agent/finance-tools.ts), which answers date-range spending questions.

`list_reviews` already computes a [scope preview](../../src/lib/domain/review-service.ts) for the previous month, discards counts and previous-selection flags, then re-reads raw names. Preserve the `{}` response and raw `name`. For a validated date pair:

- Find matching saved reviews with a **new** owner-scoped overlap filter (`start ≤ requestedEnd` and `end ≥ requestedStart`). Page the matches. Change the strict input, adapter and declared output together; test old clients.
- Reuse `previewScope` once for the requested dates **only for suggestions**: per-account row counts and prior comparable selections. These never identify which review applies. This avoids `preview_review_scope` and live evaluation of every historical review.

**Resolve two different meanings of “next.”** The [workspace](../../src/components/review/review-workspace.tsx) prioritizes open decisions, then Later. The [summary](../../src/components/review/review-summary-panel.tsx) prioritizes a partial check, statement mismatch and unverified evidence before an open decision. Refine the extension's open-first wording before implementation: share one domain policy with `nextAction` following the summary and `nextDecision` following [queue ordering](../../src/components/review/queue-order.ts). For example: “Last reviewed December 3. Two decisions are open and one is saved for later. Check the statement mismatch first.” Categorizing a group won't fix a statement.

- `left = openItems − deferred`; Later and dismissed are separate. `queue.total` counts bank records. Preserve `COMPLETED_WITH_OPEN_ITEMS`; changed facts can make a saved completion live `IN_PROGRESS`. Never infer the cause from timestamps. If live evaluation fails, report only dated history.
- Above 10,000 records, label results partial, recommend a narrower scope, and suppress all-clear conclusions. Offer a new narrower review if receipts lock the existing scope. Observed dates are not reconciliation; the [coverage tier](../../src/lib/domain/coverage-tier.ts) can include owner attestation. Only offer available handoffs; the [web kill switch](../../src/app/review/layout.tsx) is separate.
- Each page can recompute the full snapshot, including coverage and up to 10,001 fetched entries. Bind opaque, integrity-checked decision cursors to owner, review, filters, ordering and prepared version. Check ownership on every call and give the same error for unknown and foreign IDs. Reject stale pages with restart guidance, including after a defer or regrouping. A page is never a selection. If the review keeps changing, hand off instead of restarting automatically.
- Add a separate bounded `get_review_item` only if owners need to inspect exact rows in conversation. Require type, key and item version; bind row continuations too. Don't give `list_review_items` a second response shape or reconstruct group membership from merchant text.

**Prepare and Act remain separate decisions.** Future previews should persist nothing and link to app approval. Any future Review write needs trusted owner confirmation of the exact preview, revalidated ownership, scope, versions, locks and flags, atomic idempotency and recoverable receipts. A model-supplied `confirmed: true` cannot authorize it. Saving a future rule is a separate choice.

## How to decide whether it worked

1. **Before adding tools:** check the full inventory, fix the misleading descriptions and document legacy exceptions. Compare the same 30 representative owner questions in OpenCode and Claude Code with synthetic fixtures. Record search rank separately from first safe call, calls to answer and correct handoff. Proposed bar per client: ≥27/30 correct first steps, zero writes for information requests, zero false financial conclusions. Revisit filtered discovery if this fails or clients truncate.
2. **Before moving registration:** compare real `tools/list` output before/after under base, statements-only, parity, all-enabled and nested gates (e.g. Close Velocity × Tax Close × direct approval). Require identical existing names, order, schemas, scope challenges and annotations except reviewed changes. Exercise tenant, foreign-ID and missing-scope failures. Report catalog byte deltas.
3. **Before shipping the pilot:** verify web/status/detail agreement, duplicate names, overlapping periods, stale completion, deferred-only queues, missing evidence, mismatch, stale cursor and links. Repeat the size fixtures above; target <8 KB for the one-account status `result` even at 10,000 entries, no editor/history reads, and no completion claim at 10,001. Measure query count and latency separately, including repeated pages. Use test fixtures, not production usage counters.
