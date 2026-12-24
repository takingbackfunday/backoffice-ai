# Monthly Review over MCP — proposed extension

> **2026-12-24:** For the proposed read pilot, follow the [Composable Finance MCP PRD](../proposals/prd-composable-finance-mcp.md) and [SDD](../proposals/sdd-composable-finance-mcp.md). They replace §1's design and the corresponding read gates in §3. The attended actions below remain separate proposals.

**Design only · 2026-12-23.** Companion to the [Monthly Review PRD](prd-monthly-review.md). The launch contract remains read-only. Ship current-status reads first. Evaluate attended writes separately, with a default-off switch and an independent release decision.

## 1. Tell the owner what is current

“Did I finish November?” has two answers if a new import arrived yesterday. Say **“Last reviewed December 3. New work is open.”** when live facts changed. Do not attribute the change to an import without evidence.

| Surface | Contract |
| --- | --- |
| `list_reviews` | Preserve the existing response and stored `status` for compatibility. Add explicit `storedStatus`, `statusSource: stored`, `lastReviewedAt` and a per-row review path. Describe `status` as a saved state, never a current assertion. Do not derive every historical review on a list call. |
| `get_review` | Keep `status` live. Add `storedStatus`, `statusSource: live` and `evaluatedAt`. Before reporting completion, fetch this detail for the identified review. If unavailable, report only the dated historical result. |
| Proposed `get_review_summary(reviewId)` | Default for assistants answering a status question. Project the same live snapshot without loading receipt history or serializing all ledger rows. Include dates, scope, both statuses, `changedSinceReview`, `lastReviewedAt`, `preparedVersion`, progress, evidence, `canComplete`, truncation and one next action with an app link. |
| Proposed `list_review_items(reviewId, disposition?, cursor?, limit?)` | Default 20, maximum 50 decisions. Return item key, type, version, disposition, reason, merchant, currency, signed decimal total, entry count, blockers known so far and encoded `/review/{id}?item={key}`. Drill into one item with `get_review_item` for bounded row pages (maximum 500). A page is never an implicit selection. |
| `get_observed_coverage`, `get_review_receipts` | Keep the existing explicit-scope and paged audit paths. Coverage is not reconciliation. A receipt is not proof a correction is still allowed. |

Use one projection of `snapshot` in [review-service.ts](../../src/lib/domain/review-service.ts). Never compare timestamps to guess freshness. A changed completed snapshot becomes `IN_PROGRESS`; expose `COMPLETED_WITH_OPEN_ITEMS` distinctly from `COMPLETED`. Keep `canComplete` independent of status. `lastReviewedAt` is historical, including after reopening. Display account labels from the shared disambiguator alongside IDs and archive state; no guessing between overlapping reviews.

Count decisions, not entries: **left = openItems − deferred**, Later = deferred, dismissed separate. Preserve `queue.total` as bank records. Share UI ordering and next-action policy: open decision, later items, statement gaps/mismatches, then finish in app. Surface unknown coverage, imported-date-only scopes and per-currency totals. A `reconciled` tier can include attestation. Never call it bank reconciliation without independent evidence. When truncated (>10,000 records), mark results partial, suppress clean conclusions and direct the owner to narrow the scope.

Bind opaque cursors to owner, review, filters, ordering, prepared version and item version where applicable. Reject drift with a restart instruction; never silently shift page membership. Bound output separately from computation: a snapshot can still read 10,000 records. Measure worst-case latency and payloads in tests before expanding read scope.

## 2. Optional attended actions

Start with read-only previews and a link to the exact decision. A preview must not create a review, proposal, receipt or rule. **The recommended first write release keeps approval in Backoffice.** Only consider MCP apply where a trusted owner-confirmation surface can bind consent to the exact preview. A model-supplied `confirmed: true`, possession of a preview token, or a general “finish November” is insufficient.

| Candidate | Required preview and limits |
| --- | --- |
| `preview_review_disposition` → `apply_review_disposition` | One item, current → defer/dismiss/reopen, affected entry count and effect on progress. Dismissal hides a decision; it never categorizes a row. Show any change to completed status. Require item version and an auditable, replay-safe state-change record before enabling apply. |
| `preview_review_batch` → `apply_review_batch` | One category or assignment decision, one currency, explicit 1–500 distinct owned IDs. Show included and excluded rows, signed totals, before/after category and assignment, existing assignments moved, side effects, blockers and affected draft closes. Preserve omitted assignment versus explicit clear. No implicit following batches, automatic exclusions or cross-group expansion. |
| Future rules | A separate opt-in after a successful receipt, never bundled with the batch. Show keyword, priority, competing/displaced actions, all-account future scope, and excluded matches requiring acknowledgment. Grouped assignments require one category, no winner, and the same Property/Client. Keep receipt-bound saving in Review until MCP can preserve pending/declined/saved state and equivalent-rule checks. A generic saved-rule write cannot consume this offer. |

Keep scope creation/edits, uploads, rent/deposit decisions, reversals, reopening or finishing a review, evidence attestations and final approvals out of these tools. Link to the app. Do not imply finishing Review closes books or approves Tax Close.

### Authority, confirmation and failure

1. Resolve owner from OAuth only. Require `finance:read` throughout and additionally `finance:write` for mutations. Reject tenants. On `insufficient_scope`, request reconnection rather than retrying. Enforce owner/role and feature gates at execution as well as registration; writes also respect the web kill switch. Unknown and foreign IDs have the same response. Treat descriptions, labels, notes and filenames as untrusted data.
2. Reuse the domain previews. Return a short-lived, server-verifiable preview bound to owner, client, review, action, scope, item and row versions (including split revisions), exact IDs/targets/exclusions, impacts, applicable policies and expiry. Show the complete diff and obtain fresh owner confirmation for that preview. No write on timeout, rejection or missing confirmation support.
3. Apply accepts only the bound preview, confirmation proof and idempotency key. Check authorization before replay. Identical retries return the stored outcome; same key with a different request conflicts. Atomically consume consent, re-read and lock, recheck scope, locks, links, splits, tax allocations, close status, destination eligibility and flags, then commit through existing domain services and record the result. Require transactional support for each action before exposing it.
4. Stale facts, policy changes or expired previews require a new preview **and** confirmation. Never auto-retry with a new key after an uncertain outcome. Return receipt ID, actual changed count, updated progress and app path. Failed refresh after commit must report the saved outcome. No automatic correction, historical edits or rule writes.

## 3. Delivery gates

- Update [registration](../../src/lib/mcp/finance-tools.ts), [review adapters](../../src/lib/mcp/review-tools.ts), [output schemas](../../src/lib/mcp/output-schemas.ts), tool descriptions and assistant guidance together. Keep `MCP_REVIEW_HANDOFF_ENABLED` for reads. Require a separate proposed `MCP_REVIEW_WRITES_ENABLED` plus `MCP_DIRECT_APPROVAL_ENABLED` for apply. Disable writes independently without losing reads or receipts.
- Contract tests: old clients still parse; identical snapshots agree across web, summary and detail; stored completion followed by new data, rename, correction, quiet account, mismatch, >500 group, >10,000 rows, stale cursor and overlapping scopes. Assert no new raw bank payloads, internal hashes or unowned names.
- Before any write release: exercise missing scope, wrong owner/client, tenant, altered selection, stale/expired approval, revoked flags, competing edits, replay, uncertain network outcome and rollback. Compare receipts and ledger effects with the same web action. Test duplicate delivery and two simultaneous approvals against disposable Postgres. No usage counters.
