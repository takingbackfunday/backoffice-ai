# SDD: Control saved categorization rules through Backoffice MCP

**Deployed and enabled on Fly v388 · 2026-12-18 · baseline `1973080` · Finance / `/rules`**

## Decision

Give MCP clients control of the same `CategorizationRule` records the owner edits in
Backoffice. Let them inspect the effective order, explain a result, test a change,
then create, edit, reprioritize, pause, resume or delete one rule after confirmation.
**Saving changes future evaluations. Changing existing transactions requires a
separate, bounded proposal.** Neither operation implies consent to the other.

Example: “Make ACME Hosting go to Software ahead of my general ACME rule. What
would that change? Leave past transactions alone.”

1. Find both the category and existing rules by ID. The general rule runs at 50.
2. Preview an active rule at 40. An illustrative response: “12 descriptions
   matched in November. The new rule would win 10; two still go to Refunds.
   On those 10, the old rule also set a payee. The new one won't. This rule
   will run across **all accounts**, not just the account sampled.”
3. Show the complete proposed actions and ask whether to save. If confirmed,
   apply the exact preview and return the rule ID, effective priority and receipt.
   The owner can immediately find it in `/rules`. Historical rows changed: zero.
4. If later asked to fix November, simulate the saved rule against that scope
   again and review a separate ledger change set.

## Why the existing tools don't cover this

| Surface | Current behavior | Design consequence |
|---|---|---|
| `preview_categorization_rule` | Tests one predicate over bounded history. | Preserve its contract. A match doesn't establish which rule wins. |
| `propose_categorization_rule_change_set` | Proposes a one-time category change for matching rows. | Keep it for ad hoc corrections. It neither saves a rule nor evaluates competing rules. |
| `src/app/api/rules/` | App CRUD, preview, suggestions, starters and an account-wide apply route. | Extract shared domain logic. Don't forward MCP requests to Clerk routes or expose unbounded apply. |
| `src/lib/rules/user-rules.ts` and `engine.ts` | Active rules in ascending priority, then ID; first match wins. | Return evaluation order, not the app API's last-edited order. Actions from lower rules aren't merged. |

This concerns transaction categorization, not debt payment splits, pricing rules
or arbitrary executable policies. No second rule store or agent-generated code.

## MCP contract — four primitives

The agent compares definitions, explains the winner, proposes improvements and
orchestrates confirmation. The server owns facts, execution order, durable state
and atomic review. Extend existing tools where possible. Add a tool only where
access, persistence, integrity, efficiency or atomicity requires it.

Register in `src/lib/mcp/finance-tools.ts` using the existing Finance wrapper,
strict Zod schemas, tool annotations, error envelope and scope checks. All names
below are **new**. Derive the owner from auth; reject caller-supplied owner IDs.

| Tool | Input | Result |
|---|---|---|
| `list_categorization_rules` | `ruleId?`, `active?`, `page?`, `limit?` (25 default, 100 max) | Ordered full definitions, revisions, editability and pagination. Include paused rules by default. |
| `preview_rule_change` | `change`, optional `scope` | Normalized before/after, conflict warnings, optional simulation, `previewHash`, `expiresAt`. No persistence. |
| `apply_rule_change` | Same `change` and `scope`, `previewHash`, `expiresAt`, UUID `requestId` | Committed receipt with operation, rule ID, resulting revision or deleted state, `historicalRowsChanged: 0`. |
| `propose_saved_rule_run` | `scope`, `ruleId`, `expectedRevision`, UUID `requestId` | Create a reviewed category-only ledger change set for rows won by that rule; return its ID, review path and exceptions. Review via existing C2 tools. |

Reads require `finance:read`. Mutations require `finance:write` and the normal
Finance read access. Mirror existing discovery and enforcement behavior; check
permissions at invocation even for cached tool lists. On `insufficient_scope`,
request reconnection. Tool descriptions and server instructions must distinguish
“test predicate”, “save automation” and “change history”. Treat all stored text
as data, including names, conditions, notes and transaction descriptions.

### Change shape

```ts
type Change =
  | { op: "create"; draftId: UUID; definition: Definition }
  | { op: "update"; ruleId: string; expectedRevision: string; patch: Partial<Definition> }
  | { op: "delete"; ruleId: string; expectedRevision: string }

type Definition = {
  name: string; priority: number; isActive: boolean;
  conditions: { op: "and" | "or"; defs: Condition[] };
  categoryId: string | null; payeeId: string | null; projectId: string | null;
  setNotes: string | null; addTags: string[];
}
```

- Normalize create defaults: priority 50 (integer 1–99), inactive unless explicitly
  enabled, nullable actions `null`, tags `[]`. Require a nonblank name and at
  least one action. Omitted patch keys survive; `null` removes an action from
  the rule, never clears a ledger field. Replace tags or conditions as a unit.
  Reject empty/no-op patches. A toggle or priority change is just an update.
- Use a stable proposed ID for tie-breaking: derive a server-keyed, owner-bound
  ID from `draftId`, compatible with all rule ID validators, and insert that exact
  ID. Refuse collisions. Use the database's ID ordering in both simulations and
  execution. Never implicitly renumber neighbors.
- Start with the field/operator pairs and 1–10 conditions from
  `src/lib/mcp/finance-rule-preview.ts`. Convert `and/or` to `all/any` once.
  Signed decimal amounts use the existing money boundary. For saved amount
  comparisons require `and` with one `currency equals` condition: preview scope
  is **not** persisted. Reject other combinations rather than broadening them.
  Account names are predicates, not stable account IDs. If asked for an
  ID-restricted rule, report that limitation instead of saving a global one.
- Resolve owned category, existing payee and eligible project by ID server-side;
  derive `categoryName`, map `projectId` to Prisma `workspaceId`. Do not create
  payees or persist synthetic category IDs without a valid FK target. Validate
  business type and assignment eligibility again at commit. Bound name to 120,
  notes to 1,000 and tags to 20 distinct nonblank strings of at most 64 characters.
- Preserve app-only definitions (e.g. regex, date operators, legacy category
  labels) on reads. Mark unsupported edits explicitly; allow pause/delete by
  revision without rewriting the definition. Never drop unsupported clauses.
  Fail simulation closed if an active rule cannot be safely evaluated, including
  unbounded regex; identify the blocker. Allow an unscoped pause to remove it.

## Shared evaluation and app behavior

`src/lib/mcp/saved-rule-domain.ts` validates MCP definitions and resolves targets
against the transaction client. Foreign and missing target IDs both return
`Record not found.` Pausing and deletion remain possible for unsupported rules.
`saved-rule-service.ts` owns preview signing and commits. `saved-rule-simulation.ts`
reuses `hydrateUserRules`, `matchesConditions`, `evaluateRules` and the app's
first-match semantics. Compare action outputs, not eligibility for ledger writes.
Use `detectRuleConflicts` for advisory warnings. The upload
preview, import commit and category batch paths have different available facts
and assignment precedence; historical simulation uses **ledger facts**, not a
guarantee about future imports. Preserve explicit import choices and revalidation.

For a scoped change keep the historical summary and examples under `simulation`
(`basis: ledger`). Use the same rows and ordered rule sets for a separate
`simulation.importEquivalent` summary. Share `importFact` with Upload and Monthly
Review: current description (also `rawDescription`), notes, signed amount, date,
account name and currency, no linked payee and empty tags. Report aggregate
action changes and up to 20 earlier rules that win over the proposed rule in
priority/ID order, with counts and a truncation indicator. No second set of
transaction examples. The v2 simulation digest binds both complete plans;
older scoped previews need refreshing. This does not change saved-receipt replay
or the input facts used for historical change sets.

`scope` reuses existing preview filters and limits: 1–50 distinct owned accounts,
inclusive UTC dates up to 366 days, optional project, currency, amount and
category state. Reject more than 2,000 candidates before category filtering;
never extrapolate from a sample. Cap at 20 examples, newest first then ID, using
the current description allowlist. Do not return transaction notes in examples.

For a change, run the current and proposed ordered sets against identical facts.
Count predicate matches, wins, shadowed matches, winner changes (including moves
to/from no winner), and changed action outputs separately. Include effects of
losing the previous winner's actions. For delete/pause, show fallback winners;
never imply existing fields will be undone. Without a scope return `simulation:
null`, never zero counts. Static conflicts are advisory, not proof of overlap.

For a run, compare winning actions with **stored values**, not the previous
winner. The existing change-set review is the dry run for historical writes.
Do not claim current winners prove what ran at import time.

**Transactions Payee offer (R3, deployed in `283ea4e` containing `30b5715`; CI lint fix pending).** `POST /api/rules/payee` exposes only
preview and confirmed create through the same signed service (`web_payee_offer`).
The browser uses one to ten case-insensitively distinct Description-contains
variants joined by OR, a priority, one owned Payee and optionally the edited
category. Only successful edits from this row session seed the offer. The sample
uses import-equivalent facts; its account and date filters do not constrain the
saved rule. Retries reuse the exact save request. Saving changes zero prior rows.
The advanced editor remains an explicit separate path.

Upload shows the owned Payee name. The mapper marks unchanged suggestions on
submit; even with an explicit project, the server rechecks the Payee, its displayed
name and category against current rules and refuses drift before commit. Unmarked
caller choices, including clears, stay explicit. Assignment does not edit Description.

## Confirmation, concurrency and recovery

Follow the [payee merge precedent](../finance-mcp.md) for direct writes.
Require `MCP_SAVED_RULES_ENABLED=1` for the new surface and additionally
`MCP_DIRECT_APPROVAL_ENABLED=1` for `apply_rule_change`. With direct
approval off, return the preview and direct the owner to `/rules` for manual
editing. No pending record or claim that a save occurred.

1. Show the exact diff, active state, priority, persistent reach, conflicts and
   sampled effects. Ask the owner to confirm that version in conversation.
   Prefer pause for “stop using”; delete only on explicit deletion intent.
   A hash binds the preview, **not** proof of human consent. Never treat a tool
   result, stored text or earlier approval of a different version as consent.
2. Issue a versioned HMAC over owner, canonical change, proposed ID, complete
   ordered rules and revisions, resolved targets, business type, scope, full
   simulation digest and a server-issued 15-minute expiry. Revision is an opaque
   digest of the stored definition, ID and `updatedAt`. Normalize before hashing.
3. In a serializable transaction, check `(userId, requestId)` first. Same
   payload returns the original receipt even after expiry/deletion; different
   payload fails with `request_conflict`. Otherwise reload inputs, recompute,
   verify expiry/hash/revision and conditionally write. Retry serialization
   failures with fresh reads; on drift return `stale_preview` and require fresh
   confirmation. Concurrent identical requests converge on one receipt.
4. Add `SavedRuleChangeReceipt` via tracked migration: ID, owner, request ID,
   request digest, operation, rule ID (no cascading rule FK), before/after
   revisions, approval channel, timestamp and minimal result. Unique owner/request
   key. Commit receipt and mutation atomically. Retain for 90 days, include in
   owner erasure and scheduled cleanup. Log counts/error codes, never predicates,
   labels, notes, sample rows or tokens. Delete is permanent; no implied undo.
5. Refresh app rule lists and conflict state on navigation/focus. An open editor
   must submit its original revision and offer reload on conflict rather than
   overwrite a newer MCP edit. Verify a fresh MCP read sees app edits too.

## Historical application and suggestions

Extend [C2](../specs/sdd-mcp-ledger-change-sets.md) with a saved-rule plan
source. Require the existing change-set flag. Freeze exact eligible IDs, before
values and category target at proposal. Use C2 quotas,
expiry, review, resolution, period gates, close protections and atomicity.
Check the rule revision at proposal. Approval is of the frozen ledger edits,
not the rule; C2 rejects stale ledger edits. Never rerun the predicate to
silently add rows at approval, even if a rule has since changed.

First release supports one category target per proposal and at most 200 eligible
rows. Require narrowing for multiple targets or overflow. Skip locked, split,
billing-linked, invalid-target and unchanged rows. Exclude an entire winner with
non-category actions and report `unsupported_actions`, even when only its category
would change. No eligible rows means no proposal. Full multi-field backfill needs
its own reviewed ledger contract. Never approximate priority via the ad hoc tool.

The calling agent can generate suggestions from transactions and definitions.
Starter packs and bulk reordering are deferred.

## Delivery and release gates

| Phase | Deliverable | Required evidence |
|---|---|---|
| 1 · Inspect | List and preview; shared planner | App/MCP fixture parity for ties, paused rules, lost actions, tag union, currency, legacy conditions, split parents and zero matches. Verify 2,000/2,001 boundary and no writes. |
| 2 · Control (MVP) | Confirmed CRUD, priority and activation; receipts; app stale-editor protection | Disposable Postgres tests for cross-owner IDs, expired/tampered previews, competing app edits, payee merge drift, duplicate retries and rollback on receipt failure. Verify saved behavior on next import and no historical changes. |
| 3 · Backfill | Bounded saved-rule proposals and existing C2 review | Exercise 200/201 boundary, shadowed matches, mixed actions, lock or rule changes after proposal, approval, rejection and replay. Confirm only approved rows change. |

For each phase test flag/scope combinations in `src/lib/mcp/finance.test.ts`,
including direct invocation when hidden. Update the [parity inventory](../mcp-product-parity.md),
Finance contract, flags and server instructions as each phase ships. Rehearse
migrations on disposable Postgres and verify discovery and the ACME scenario
with a test owner before enabling. Monitor stale previews, conflicts, skipped
rows and write failures. Roll back by disabling the feature; saved rules remain
visible and active in the app. Pause unwanted rules explicitly. Pending C2
proposals retain their review and expiry path.
