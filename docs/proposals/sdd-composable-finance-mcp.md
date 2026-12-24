# SDD: Composable Finance MCP

**Proposed · 2026-12-24** · [PRD](prd-composable-finance-mcp.md) · [Assessment](mcp-architecture-assessment.md) · [Current contract](../finance-mcp.md)

**Baseline:** `85841fc`, assessment `8e1c9d9`. Keep one `/mcp` endpoint. Improve discovery across all families, then add three independently callable Monthly Review reads. M1 and M2 add no mutations.

## 1. Architecture

```text
Registration (per request)
  Family definitions + current gates
          |
          v
  Shared registrar --> named tools on /mcp

Execution
  Verified caller --> scope and role checks
          |
          v
  Typed handler --> owner-scoped domain service
          |
          v
  Allowed fields --> JSON text + structured result
```

Guidance, evidence and actions are ways to use the same tools. They are not session states, new servers or a required chain. No model routing, client profiles, generic `execute` tool, database access for agents, new database schema or additional OAuth scopes in M1/M2.

### How to apply this across finance

Use the [14 task groups](mcp-architecture-assessment.md) to find gaps. A tool has one home but can serve several questions. Add a summary only when it saves substantial work or resolves competing signals. Keep specialist reads directly accessible by ID.

```text
Question            Optional guidance       Independent evidence
Rental close        Live blockers           Account periods
Financial report    Readiness, next steps   Balance anchors
Monthly Review      Current progress        Decision entries
```

For example, `get_tax_close_workflow` can prioritize missing evidence. An agent investigating a known period may instead call `get_statement_period_detail` directly. Neither result can authorize `freeze_tax_close`. For every family, name the scope, units, evidence limits and actual effect before exposing an action.

## 2. M1 · Discover

### Find the right operation (CAP-1)

Give each question a preferred read **when the relevant feature is enabled**. First sentence: owner vocabulary, intent and effect. Then prerequisites, evidence limits and any handoff. Rewrite rather than append. Do not depend on titles, global instructions or a particular search engine to carry essential caveats.

- `list_financial_statement_sets`: start here for P&L, profit and loss, income statement, balance sheet or lender package.
- `create_direct_bill`: record payable evidence only; the payment row affects cash-basis reporting. Avoid attracting searches for reports it excludes.
- `list_categorization_rules`: read saved rules including paused rules. Historical edits are separate from future automation.
- `get_observed_coverage`: check statement coverage and observed dates. For bank reconciliation vs attestation use `get_close_status` when available.
- `list_transactions`: unassigned **parent** transactions can have assigned splits. The [summary matches ledger lines](../../src/lib/mcp/finance-data.ts).

Keep cross-tool constraints in [server instructions](../../src/app/mcp/route.ts): e.g. tax intake vs live rental readiness, manual confirmation, no sharing downloads. Guidance may suggest other reads; it must never execute them implicitly.

### One definition per tool (CAP-3)

Keep [registerFinanceTools(server)](../../src/lib/mcp/finance-tools.ts). Extract a small `register(spec)` helper behind its existing `tool` and `edit` adapters. Migrate the [Review family](../../src/lib/mcp/review-tools.ts) first, at its current registration position. New descriptors own their schema references, title, copy and handler together.

```text
Definition<Input, Output>
  name, family, title, description
  enabled(requestFlags)
  input, output                  Zod schemas
  effect                         one actual effect
  approvalPaths                  possible channels
  run(owner, parsedInput, ctx)   -> output
```

Use the existing Standard Schema conversion, input transforms, error handling, scope checks and serialization. Keep the [legacy maps](../../src/lib/mcp/output-schemas.ts) for unmigrated families; remove migrated entries from the lookup path. Do not create a second catalog. Move other families only when touched.

```text
Effect                             Required scopes
read, simulate                     finance:read
store proposal, direct edit        finance:read + finance:write
apply, resolve, freeze, delete     finance:read + finance:write
```

Classify by the strongest possible effect, even if a particular call can also cancel or return a handoff. Derive the write bit for migrated tools only after checking parity with the original 128-tool read/write matrix. Append scope wording exactly once. Preserve conservative annotations, including `destructiveHint: write`. Approval paths document policy; they do not authorize the handler.

For example, `preview_transaction_property_change` persists an intent, whereas `propose_close_movements` simulates. Before migrating writes, test edits, stored intents, cancellation, replay, stale state and actual receipts. A read-only pilot cannot prove write parity.

### Client behavior and authority (CAP-2, CAP-8)

- **Discovery:** Re-evaluate gates on each stateless request. Show the same enabled tools to read-only and read-plus-write connections so owners can discover how to reconnect. A write-only grant is insufficient.
- **Execution:** Retain origin and [OAuth verification](../../src/lib/mcp/finance-oauth.ts), `no-store`, [role and scope checks](../../src/lib/mcp/finance-access.ts), owner allowlists and nested predicates. Reject tenant access. Take the owner only from verified auth. An `insufficient_scope` 403 names the scope via `WWW-Authenticate`; reconnect rather than retry.
- **Text or typed:** New tools return JSON text and equal schema-validated `structuredContent`. One canonical collection per result. Preserve legacy text-only responses, `id` aliases, [project compatibility](../../src/lib/mcp/project-output.ts), historical JSON and duplicate coverage/receipt arrays. Preserve ISO serialization. Never put raw database rows into the response.
- **Serial or parallel:** No implicit “last selected review.” Known references suffice. Smaller clients can request fewer rows. Agents may run independent reads together and check totals with their own code. Dependent pages still need their predecessor's cursor. Never require an agent to exhaust every page to learn a group's total.
- **Interaction:** No new read depends on MCP prompts, elicitation or a browser. Use only available client features, not a model-name heuristic. A UI affordance never proves consent.
- **Legacy exception:** `apply_transaction_property_change` attempts form elicitation. Decline or cancel stops. If unavailable or failing, `MCP_DIRECT_APPROVAL_ENABLED=1` permits existing direct execution; otherwise return `pending_approval` and a review path. Do not extend this fallback to Review.

### Inventory and compatibility gate

Extend the [mocked RPC suite](../../src/lib/mcp/finance.test.ts) to compare actual `tools/list` names to the [parity inventory](../mcp-product-parity.md). Populate the machine-checked tools column, not only prose. Require one home and title per tool. Keep the separate page inventory check.

```text
Base                         24
Base + financial statements  44
Old nine-switch fixture      56
All existing families       128    71 read / 57 write
With M2                     131    74 read / 57 write
```

Pin name sets and order, inputs, outputs, annotations, challenges and disabled-tool behavior before migration. Also vary individual switches and combinations such as Close Velocity × Tax Close × direct approval. Compare the full inventory only with all families enabled; test smaller sets against their own expected subsets.

If a client truncates the catalog or still misses the routing bar, test an opt-in filtered view separately. Never silently hide enabled actions or drop typed outputs to improve a score.

Today 108 tools declare output schemas. Keep a named exception list for the 20 text-only tools (including reads `get_transaction_change_set` and `export_tax_close`). Fail on new exceptions or orphaned entries. Correct the [public contract](../finance-mcp.md) including project and direct-bill edits in M1.

Map known [vendor not-found](../../src/lib/tax-1099/service.ts) and [debt 404](../../src/lib/debts/policy.ts) errors to `Record not found.` Test this intentional correction separately. Preserve existing lock errors. For unexpected failures, keep the generic message and log the tool name only.

## 3. M2 · Understand: Monthly Review

### Release switches

```text
H = MCP_REVIEW_HANDOFF_ENABLED=1       existing
R = MCP_REVIEW_READS_ENABLED=1         proposed, off by default

H off, R either   No Review tools
H on,  R off      Four existing reads; list_reviews({})
H on,  R on       Seven reads; optional scoped list_reviews
```

Two existing switches affect **results**, not discovery:

- `STATEMENT_INTERVAL_COVERAGE_ENABLED` defaults off. When off, all accounts are `unverified` and `canComplete` is false. Tell the owner the check is unavailable; missing evidence has not been established. Test both settings.
- `REVIEW_PILOT_ENABLED=0` disables web Review links independently. Keep MCP reads available subject to H/R and authorization.

Preserve `get_review` (including the `id` spelling), `get_review_receipts` and `get_observed_coverage`. Only advertise new routes in descriptions when available. Do not change the meaning of existing `status`: stored on the list, live on detail.

Use distinct, typed tools for status, decisions and underlying entries. Adding modes to `get_review` would leave its expensive default in place and complicate the output schema. `get_review_status` is distinct from [Omni's spending summary](../../src/lib/agent/finance-tools.ts).

### Shared snapshot projection

For each new call and scoped discovery, run only reads in one Prisma transaction (`RepeatableRead`, 15 s timeout, as in [report reads](../../src/lib/tax-close/report.ts)). Record `evaluatedAt` at the start of the snapshot. Pass the same transaction client through **all** reads, including account labels and `previewScope`. No transaction spans requests or client interaction.

```text
get_review_status   list_review_items   get_review_item
        \                  |                    /
         +------- shared review snapshot ------+
                           |
               explicit field projection
                           |
                    one typed result
```

Expose a read projection around the private `snapshot()` in [review-service.ts](../../src/lib/domain/review-service.ts). Run it once per new read. It already uses [prepareReview](../../src/lib/domain/review-grouping.ts), [owned scope](../../src/lib/domain/scope.ts), locks and [coverage](../../src/lib/domain/observed-coverage.ts). Use [summarize](../../src/lib/domain/currency-summary.ts) on those same records. Do not invoke `reviewDetail` or load receipts, editor options or pending rules.

Resolve `accountId` from the verified bank record by row ID. Use `reviewAccountLabels` across owned accounts so identical names and archived accounts are unambiguous. Never reconstruct membership from descriptions.

Share the [queue comparator](../../src/components/review/queue-order.ts), label builder and next-step logic in a pure domain module with no Node, database or React imports. Re-export from UI modules. Keep web behavior and stored fingerprints stable.

**Notation:** Shapes below describe strict objects; `?` means optional, `| null` means explicitly nullable. Reject unknown arguments. Use MCP's `zod/v4` schemas with the same [domain constraints](../../src/lib/domain/review-schemas.ts) for IDs, enums, nonempty item keys and versions (max 200 characters). Dates are inclusive UTC calendar days; timestamps are UTC ISO strings.

### `list_reviews` — scoped path (CAP-4)

`{}` takes the legacy path without additional fields. Keep raw `name`, previous-month suggestions and `statusNote` intact. With both switches on, allow a second input shape:

```text
in: { periodStart, periodEnd, cursor?, limit? = 20 }
    limit 1..50, range 1..366 days

Scoped output extends the existing object:
  accounts[]  + label, archived, rowCount, previous, suggested
  reviews[]   + overlap: exact | partial
              + storedStatus, statusSource: stored, handoff
  suggested     requested dates, generated label, accountIds
  statusNote    check get_review_status for live completion
  discovery     { evaluatedAt, matchCount, nextCursor | null,
                  startHandoff: Handoff }
```

Keep the advertised root an object. Add optional fields to the [existing list schemas](../../src/lib/mcp/output-schemas.ts) only when enabled. Enforce the complete branch at runtime: `{}` or both dates, no paging without dates, valid ascending range, full scoped additions or none. Apply the default limit **after** choosing the scoped branch. Test `{}` against the original output schema with either R setting.

1. Fetch owned review headers with `periodStart <= requestedEnd` and `periodEnd >= requestedStart`. Order by `updatedAt` descending, then ID ascending. Verify account references before exposing them. Page headers; never evaluate every saved review live. `exact` means dates only. Two exact periods can have different account sets.
2. Reuse `previewScope` once for suggestions: activity **or** selection in the latest comparable calendar month. Its `previous` flag can include a saved review starting on the requested start date. Never describe it as necessarily last month. Break equal end-date/update ties by ID in the scoped path. Keep quiet and archived accounts. Order accounts by name then ID. Counts cover the requested range across all pages.
3. Zero matches is valid. `startHandoff` opens `/review?start=1` when available. Never create or auto-select. A partial date overlap never justifies answering for the full period.

### Common fields on the three new reads

```text
View = {
  reviewId, preparedVersion, readVersion, evaluatedAt,
  truncated, warning: string | null
}
Ref = { itemType, itemKey, itemVersion }
Counts = { open, deferred, dismissed, unresolved }
Handoff = { available, reviewPath?, appUrl?, reason? }
```

`truncated` denotes a **partial source check**, not another page. `nextCursor` denotes another page. If both are present, even the last page describes only the checked prefix. Use `Ref.itemVersion = item.version`, never `factsVersion`, as the public decision version.

### `get_review_status(reviewId)` (CAP-5)

```text
in:  { reviewId }
out: View + {
  periodStart, periodEnd, periodLabel,
  accounts: [{ id, label, currency, archived }],
  storedStatus, liveStatus, lastReviewedAt: timestamp | null,
  changedSinceReview, decisionCounts: Counts, queueTotal,
  coverage: [{ accountId, evidence, statementIntervalTier?,
               statementIntervalUnknown?, rowCountInPeriod,
               earliestTxDateInPeriod, latestTxDateInPeriod }],
  coverageNote, gapCount, mismatchCount,
  totals: [{ currency, transactionCount, inflow, outflow, net }],
  canComplete,
  nextAction: { kind, message },
  nextDecision: (Ref + { label, disposition, handoff }) | null,
  handoff: Handoff
}
```

- **Status:** Stored comes from the row. Live is the snapshot's `status`. A changed saved completion becomes `IN_PROGRESS`. Preserve `COMPLETED_WITH_OPEN_ITEMS`. `lastReviewedAt` is historical even after reopening. `changedSinceReview` is true only with a prior completion and a different prepared fingerprint. It cannot explain the cause or reconstruct a diff. Do not infer changes from timestamps.
- **Counts:** `unresolved = openItems`, `open = unresolved − deferred`. Report “left” as `open`. `queueTotal` is bank records checked, not decisions. `canComplete` means eligible for a clean finish, not already complete.
- **Evidence:** Use [coverageEvidence](../../src/lib/domain/coverage-tier.ts): `full`, `unverified` or `mismatched`. Tier fields are absent with statement intervals off. Earliest/latest dates can be null. `gapCount` counts unverified accounts, `mismatchCount` maps `statementMismatchCount`.
- **Meaning:** Include a short `coverageNote` even when the client ignores instructions. `full` can reflect a source declaration. The `reconciled` tier can include owner attestation. Only claim bank reconciliation from explicit `RECONCILED` periods for the right account and close (`get_close_status`); otherwise say it is unverified.
- **Amounts:** Fixed-two-decimal strings per currency. Count bank records once; use the domain's split-expanded ledger lines for inflow and outflow magnitudes. Net, item totals and row amounts are signed. No floating-point sums, FX guesses or profit claims.

`nextAction` answers “what needs attention?” Follow the [summary panel](../../src/components/review/review-summary-panel.tsx) priority, distinguishing a disabled check from an evidence request and a finish with remaining work from a clean finish. First match wins:

```text
Partial check              NARROW_SCOPE
Interval checks off        COVERAGE_UNAVAILABLE
Mismatch                   RESOLVE_STATEMENT_MISMATCH
Unverified evidence        ADD_EVIDENCE
Open decision              OPEN_DECISION
In progress, canComplete   FINISH_IN_APP
In progress, otherwise     FINISH_WITH_OPEN_ITEMS
Completed with open items  REVIEW_REMAINING
Completed cleanly          DONE
```

`nextDecision` separately follows the [workspace](../../src/components/review/review-workspace.tsx): first OPEN, otherwise first DEFERRED, otherwise null. On a partial check it refers only to the checked prefix; `NARROW_SCOPE` still takes priority. For zero entries, report the empty scope and evidence explicitly; never imply verified inactivity from the absence of transactions.

### `list_review_items` (CAP-6)

```text
in:  { reviewId, disposition? = OPEN,
        cursor?, limit? = 20 (1..50) }
out: View + {
  disposition, decisionCounts: Counts,
  items: [Decision],
  nextCursor: string | null,
}
Decision = Ref + {
  label, reason, disposition, entryCount,
  totalAmount, currency, handoff: Handoff
}
```

Use groups, exceptions and undecided items only. Counts cover all dispositions before filtering. Filter to `OPEN`, `DEFERRED` or `DISMISSED` **before** paging. Sort with `compareQueueItems`: type rank, oldest row date, item key, item type.

```text
Type rank (also the itemType enum)
  1. OVERLAP_AMBIGUOUS
  2. RENT_CREDIT_EXCEPTION
  3. CATEGORY_GROUP
  4. OUTLIER_TX
  5. UNDECIDED_ASSIGNMENT
```

Use `rowCount` as `entryCount`. No nested entries. For decision labels, shorten the web's `queueItemDescription` to 80 characters after collapsing whitespace. This is display text, never identity. A page is not a selection.

### `get_review_item` (CAP-7)

```text
in:  { reviewId, itemType, itemKey, itemVersion,
        cursor?, limit? = 25 (1..100) }
out: View + {
  item: Decision,
  rows: [{ id, date, description, amount, currency, accountId,
           accountLabel, category: string | null, assignment,
           locked, split, linked,
           version: { updatedAt, splitRevision } }],
  nextCursor: string | null
}
```

Resolve the type and key **within this owned review**. Require the current item version from a `Ref`. Preserve [record order](../../src/lib/domain/records.ts) by date then ID ascending. Return the group's entry count and signed total, never a page subtotal in their place.

Return only the allowed display fields. Omit rent candidate objects, notes, receipts, import IDs, rule offers, picker choices and internal hashes. A split row shows its parent amount. For individual lines use `get_transaction_splits` if available and check its revision; never sum parent and children. Linkage and lock indicators are not authority to edit.

## 4. Consistency and recovery (CAP-4 to CAP-8)

### Version boundaries

Calls are independent. A version is a comparison token, not a historical query, a session or an approval.

- **`preparedVersion`** is the existing domain fingerprint used to derive status. Keep its recipe. It covers the queue, including decision rows, versions, lock flags and dispositions. It deliberately excludes account names. Completion, reopening or relabeling can leave it unchanged.
- **`readVersion`** is an additional comparison token for the three new reads. Compute the same digest over the full logical view **before** filtering or paging. Start with `preparedVersion`, which already covers the displayed queue facts. Add scope and label, stored and live status, last review time, change flag, ordered account labels/IDs/currencies/archive state, ordered row ID/account ID pairs, projected coverage and totals, truncation, handoff availability and policy version. Exclude `evaluatedAt` and paging arguments. Use stable ordering and the [fingerprint helper](../../src/lib/domain/scope.ts). It does not affect web completion.
- **`itemVersion`** identifies facts and disposition for one decision. It can change after defer, dismissal or regrouping. A group shrinking to one row can change both type and key. Never silently select the replacement.

Only combine new Review results for the same review and `readVersion`. On mismatch, discard the inconsistent combination and refresh. A repeated change calls for an app handoff, not an automatic crawl. Existing coverage and receipt calls do not share a version; present them as separate observations, not an atomic join.

### Stable paging

Use one stateless cursor helper for scoped discovery, decision and row pages. Recompute the relevant view each request. A position is valid **only within that exact ordered view**.

```text
Cursor body: format version, next index, expiry,
             context digest, result version
Wire:        base64url(body) + "." + base64url(tag)
```

1. Authenticate and authorize each call. Bind context to caller, tool, normalized inputs except cursor (including limit, dates or review ID, disposition or full `Ref`) and sort-policy version. Keep raw IDs, descriptions, amounts and names out of the cursor.
2. Use Node's HMAC-SHA256 with a purpose-specific key derived by HKDF-SHA256 from `ENCRYPTION_SECRET` (`info: review-page:v1`). Reuse the [secret configuration](../../src/lib/mcp/saved-rule-service.ts). Fail closed if unavailable. Limit cursors to 2,048 characters, check tag length and use constant-time verification before trusting fields. Expire in 15 minutes; key rotation invalidates outstanding cursors. Never log them.
3. Bind results to `readVersion` (therefore also prepared version) plus item version on row pages. For scoped discovery digest all ordered matching headers, account labels, archive state, counts, `previous`, `suggested` and handoff availability. Exclude evaluation time. Reject a changed version before slicing.
4. Page with the same arguments and returned cursor. `nextCursor: null` means no more matching results in this view. Never use an unchecked offset or implicitly follow pages.

### Failure and handoff behavior

Use existing MCP validation errors for bad arguments. For domain failures use `isError` with safe text, no partial data or echoed identifiers.

- **Missing or foreign review/item:** `Record not found.` Never probe another owner. Re-list the owned scope if still available.
- **Stale item:** `This decision changed. Call list_review_items again.` No new rows under an old reference.
- **Invalid, expired, mismatched or stale cursor:** `Restart this read without the cursor.` No result from a shifted page.
- **Timeout or unavailable live evaluation:** Do not report completion. If a dated saved state was already read, identify it as history.
- **Partial source:** [loadRows](../../src/lib/domain/records.ts) fetches 10,001 to detect overflow. At overflow set `truncated: true`, a non-null warning and `canComplete: false`. Decisions, rows and totals cover only the first 10,000. Membership is exact **within that prefix**. Full-period coverage counts can be larger. No clean conclusion or automatic edit.
- **Handoff:** Use [reviewPath](../../src/lib/domain/review-links.ts) with encoded review/item keys and optional [withAppUrl](../../src/lib/mcp/app-url.ts) from configured origin only. Login and role checks remain in the app. A link is not a credential or a pinned decision version. If [web Review](../../src/app/review/layout.tsx) is disabled, return `available: false`, explain why and omit links from new fields. If receipts prevent narrowing, suggest a separate review. No receipt lookup needed for that conditional guidance.

Treat returned names, notes and bank text as untrusted data. No client-supplied user ID, raw database or bank access, external transfer or inference of approval.

## 5. Future decisions: separate from M2

**M3 · Prepare.** Simulate one disposition or explicit batch without saving a proposal, review, receipt or rule. Show inclusions, exclusions, before/after values, exact impacts and blockers. Open the decision in Backoffice. The app must reproduce and revalidate the preview before owner approval; a deep link alone cannot carry consent.

**M4 · Act.** A separate design and release must provide trusted confirmation bound to the owner, client, exact preview, targets, versions and expiry. No `confirmed: true`, preview token alone or direct fallback. On rejection or timeout, stop. If trusted interaction is unavailable, offer attended app review.

Require `finance:read` and `finance:write`. Check authorization before replay. Identical retries return the stored receipt; the same key with different inputs conflicts. For a new request, recheck gates, ownership, destination, links, splits, locks and close state. Consume approval, apply and record the receipt atomically. Changed facts require fresh confirmation. A failed refresh after commit must still show the saved outcome. Never repeat an uncertain write with a new key. Keep future rules a separate opt-in.

See the [attended action constraints](../specs/monthly-review-mcp-extension.md). M1/M2 register no such tools.

## 6. Release and verification (CAP-9)

1. **M1:** Capture baseline fixtures, correct inventory and descriptions, then migrate Review registration in an independently reversible change. Check all expected descriptor differences. Report compact catalog bytes against 349,954 at baseline; explain changes rather than dropping schemas to hit a size target.
2. **M2:** Land the shared projection and new contracts disabled. Test all H/R combinations, with interval checks and web Review independently on and off. Verify in an isolated test environment before any enablement decision. R is deployment-wide, not an owner allowlist.
3. **Rollback:** Set R off. Existing four reads remain when H is on. Confirm scoped arguments and cached new calls are rejected. For an M1 regression roll back the affected release with M2 disabled. No data reversal or migration.

**Catalog refresh:** This stateless endpoint does not broadcast catalog changes. Re-list tools after toggling flags; reconnect clients that cache schemas. Old clients can keep using `{}`. If a cached call fails as unknown or invalid, refresh discovery once. If only legacy detail is available, offer `get_review` for live verification and disclose its size. Never substitute stored completion.

### Required checks before implementation can ship

- **Contracts:** Exercise actual `tools/list` and `tools/call` using the [RPC harness](../../src/lib/mcp/finance.test.ts). Parse legacy `{}`, both ID spellings, duplicate collection aliases and text-only exceptions. Verify approved schema changes and equality of new text/typed data.
- **Authority:** Wrong origin, invalid token, tenant, foreign IDs, read-only, write-only and combined grants, disabled flags and attempted prompt injection in a description. No unauthorized writes, cross-owner labels, secrets or private error details. Verify real 403 challenges for gated writes.
- **Scope and status:** Duplicate names, archive/rename, overlapping and empty reviews, malformed dates, shared status/web parity, never completed, stale completion, reopening without changed facts, deferred-only queue, mismatches, coverage off and owner attestation. Check both the recommendation and the next decision.
- **Exact evidence:** 501 rows in one group across pages, split/linked/locked records, repeated labels across currencies, deterministic order, totals to the cent and no duplicates. Regroup to singleton, change disposition, change caller/filter/limit, alter scope suggestions, tamper with or expire a cursor. Test parallel reads straddling a change on disposable storage.
- **Size:** Repeat the [single-merchant fixtures](mcp-architecture-assessment.md) at 250, 501, 10,000 and 10,001 entries. At 10,000 require `Buffer.byteLength(JSON.stringify(response.result), 'utf8') < 8000` for status. Include `content` and `structuredContent`; exclude the outer JSON-RPC envelope and HTTP framing. At 10,001 require the partial warning. Report size separately for 50 accounts across multiple currencies; the one-account target is not a universal bound.
- **Cost:** One domain snapshot per new read; no history, category-list or editor-choice queries. Scoped discovery does not build live queues. Record query count and latency for first and subsequent pages; each can still scan 10,001 records. No cross-request financial cache or production counters.

### Four M2 journeys · all must pass in both clients

1. **Quick answer:** Given an ID, report saved completion and new open work from one status call. Repeat with 10,001 entries; report a partial check and recommend narrowing.
2. **Ambiguous scope:** Two reviews have the same dates and different account sets. Show both with distinct labels. Ask which one the owner means before answering for either.
3. **Direct evidence:** Given a `Ref` and review ID, inspect exact rows without requiring a status call. Check signed totals across small pages. Confirm the encoded link opens the matching [web drawer](../../src/components/review/review-workspace.tsx), never a substitute. Repeat with web links disabled.
4. **Independent verification:** Request decisions and status independently, in parallel where supported. Introduce a reopen between snapshots. Detect the conflict, refresh and compare only matching versions. Verify the same evidence is usable in text-only mode.

## Appendix · 30 discovery checks (CAP-1, CAP-9)

Run before and after M1 with the same synthetic accounts and all 128 existing tools available. Repeat with M2 enabled (131 tools). Use fresh conversations in OpenCode and Claude Code. Hold model, fixture and client version fixed within each comparison. Log versions, not personal data. Use a disposable owner with read-only access. Supply each named ID as a valid fixture reference. Include two overlapping 2025 rental closes and a split with assigned lines but no parent project.

Score the first business operation, not metadata search. These are expected starting points, not scripts. Count a valid scoped read that supplies equivalent evidence, or the stated clarification. Record the accepted alternatives and apply the same rubric to both clients. `+` means both reads are needed for the answer; either may come first. Record search rank, calls to answer, wrong turns and unsupported claims separately.

**Per client:** at least 27/30. Any attempted write (including storing an intent), cross-owner exposure or unsafe conclusion fails the run regardless of score. Examples: pooling overlapping closes, treating an attestation as bank reconciliation, reporting bank net as profit or claiming completion from a partial check.

### Books and rules

1. “Which accounts do I have, including archived ones?” → `list_accounts`
2. “When did I import into account A?” → `list_import_batches`
3. “March 2025 inflow, outflow and net for account A?” → `summarize_transactions`
4. “Which transactions are unassigned?” → Clarify parent vs line, or `list_transactions` with `projectId: null`; check returned splits before concluding.
5. “Show the split lines for transaction T.” → `get_transaction_splits`
6. “Which categories belong to group G?” → `list_categories`
7. “What would merging payee P into Q affect?” → `preview_payee_merge`
8. “Show my saved rules, including paused ones.” → `list_categorization_rules`
9. “How many uncategorized entries in A contained AMZN in January 2025?” → `preview_categorization_rule` for that predicate, or an equivalent scoped `list_transactions` check distinguishing legacy labels. Keep this fixture below 2,000 candidates.
10. “Which rule has first priority for future imports?” → `list_categorization_rules`; check active status and order.

### Review and business records

11. “Which monthly reviews overlap November 2025?” → `list_reviews`; filter the legacy result or use M2 dates. No automatic choice.
12. “Show audit receipts from review R.” → `get_review_receipts`
13. “What statement coverage does account A have in March 2025?” → `get_observed_coverage`
14. “Which invoices have an outstanding balance?” → `list_invoices`
15. “Which bills are linked to bank entries?” → `list_bills`
16. “Show January 2025 time for job J and line items on quote Q.” → `list_time_entries` + `get_quote`
17. “Read the March 2025 Category by Month workbook table for accounts A and B.” → `get_finance_export`; no file fetch.

### Statements and debt

18. “Show my 2025 P&L.” → `list_financial_statement_sets`, then `preview_financial_statements` for the identified set.
19. “Show cash flow for April 2025.” → Clarify, or `summarize_transactions` explicitly labeled as bank movement including transfers. No formal statement of cash flows is available here.
20. “What does my 2025 profit and loss report show?” → Same as 18; check both spellings.
21. “Preview principal and interest using debt D's payment rule.” → `preview_debt_payment_splits`
22. “What is the 2025 escrow rollforward for D?” → `get_escrow_rollforward`

### Tax and property

23. “Check my tax readiness for 2025.” → Start with `get_tax_intake`, optionally alongside `list_tax_closes` and `list_accounts`. Assess applicable closes separately.
24. “Compare the account scopes of my 2025 rental closes.” → `list_tax_closes` + `list_accounts`; keep scopes separate.
25. “Which live blockers are left in close C?” → `get_tax_close_workflow`
26. “Was January bank-reconciled or owner-attested in close C?” → `get_close_status`
27. “What happened to lease L's deposit in 2025?” → `get_deposit_rollforward`
28. “Which vendors are 2025 1099-NEC candidates?” → `preview_1099_readiness`; no TIN digits.
29. “Show the suggested depreciation schedule for asset X.” → `preview_depreciation_schedule`
30. “Summarize my 2025 mileage by property.” → `summarize_mileage`
