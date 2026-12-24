# SDD: Monthly Review Prepare (M3)

**Proposed · 2026-12-24** · [PRD](prd-m3-review-prepare.md) · [Composable Finance SDD](sdd-composable-finance-mcp.md) · [Monthly Review MCP extension](../specs/monthly-review-mcp-extension.md) · [Current contract](../finance-mcp.md)

**Baseline:** `52fde43` (M1+M2 in tree). Keep one `/mcp` endpoint. Add one simulate tool, `preview_review_decision`, over the M2 shared snapshot. M3 adds no mutations, no database schema, no OAuth scopes, no stored previews and no prompts.

## 1. Architecture

```text
Registration (per request)
  H + R + P gates (below)
          |
          v
  Shared registrar --> preview_review_decision on /mcp
                       effect: 'simulate', approvalPaths: []

Execution
  Verified caller --> finance:read + role checks (registrar)
          |
          v
  previewReviewDecisionTool (MCP handler, RepeatableRead tx)
          |
          +--> reviewReadSnapshot()      View, Ref item, counts
          +--> prepareReview() merge     category/project/flags per row
          +--> target resolution         owned category / resolveTarget()
          +--> checkReviewRules()        winners only, rules-gated
          |
          v
  simulateReviewDecision(snapshot, action)   pure domain helper
          |
          v
  JSON text + structuredContent (branch by action.kind)
```

Guidance, evidence and prepare remain ways to use the same tools, not session states or a required chain. The new tool is one named definition in the Review family ([review-definitions.ts](../../src/lib/mcp/review-definitions.ts)), registered immediately after `get_review_item` so M2 order is preserved and the M3 tool appends to the family.

```text
Effect                             Required scopes
read, simulate                     finance:read
store proposal, direct edit        finance:read + finance:write
apply, resolve, freeze, delete     finance:read + finance:write
```

`preview_review_decision` is classified by its strongest actual effect: it writes nothing, so the registrar derives `write = false` (`effect: 'simulate'`), `readOnlyHint: true`, `destructiveHint: false`, no scope challenge and no `finance:write` wording appended to its description. A read-only token can call it; a write-only grant cannot (`canUseFinance` still requires `finance:read`). `approvalPaths: []` — simulation grants no approval channel. The app handoff in the result is navigation to the decision, not an approval path, and no elicitation, prompt fallback or direct-approval switch is consulted.

Out of scope for M3, explicitly: `ASSIGN`-only actions (including explicit project clear via `projectId: null`), `RENT_CREDIT` decisions, `selectedTransactionIds` subsets, multi-`Ref` batches, note editing, rule offers/saving, review finish/reopen, stored previews/intents, signed URL tokens, generic execution tools and new OAuth scopes. Each is a separate slice or M4 (Section 4).

Reuse, do not fork: the snapshot is [reviewReadSnapshot](../../src/lib/domain/review-service.ts) (which wraps the private `snapshot()` → [prepareReview](../../src/lib/domain/review-grouping.ts)); categorization eligibility mirrors [previewCategoryGroup](../../src/lib/domain/category-batch.ts); project resolution reuses [resolveTarget](../../src/lib/domain/broad-batch.ts); rule winners reuse [checkReviewRules](../../src/lib/domain/review-rules.ts); disposition validity mirrors [setReviewItem](../../src/lib/domain/review-service.ts); handoffs reuse [reviewHandoff](../../src/lib/mcp/review-handoff.ts) / [reviewPath](../../src/lib/domain/review-links.ts); the hash reuses [fingerprint](../../src/lib/domain/scope.ts). No new grouping, eligibility or rule engine is written.

## 2. M3 · Prepare: Monthly Review

### Release switches

```text
H = MCP_REVIEW_HANDOFF_ENABLED=1       existing
R = MCP_REVIEW_READS_ENABLED=1         existing (M2)
P = MCP_REVIEW_PREPARE_ENABLED=1       proposed, off by default

H off, R/P either     No Review tools
H on,  R off, P either Four existing reads; list_reviews({})
H on,  R on,  P off   Seven reads (131 tools with all other gates)
H on,  R on,  P on    Seven reads + preview_review_decision (132)
```

P requires H and R at both registration and execution semantics: `const prepare = handoff && reads && process.env.MCP_REVIEW_PREPARE_ENABLED === '1'`, registered with `enabled: prepare`. There is no P-without-R state, because a `Ref` can only be obtained from the M2 reads and a preview without them could not be chained honestly. Gates are re-evaluated per stateless request; toggling P changes the next `tools/list`.

Two existing switches affect **results**, not discovery of this tool:

- `REVIEW_RULES_ENABLED=1` (deployment-wide, default off) enables the winners-only rule check for `CATEGORIZE`. Off: `ruleCheck: null` plus a `RULE_CHECK_DISABLED` warning. It never enables, registers or disables the tool itself.
- `REVIEW_PILOT_ENABLED=0` removes web Review links: `handoff.available` is false with the existing reason, no path is emitted, and the simulation is otherwise unchanged. `STATEMENT_INTERVAL_COVERAGE_ENABLED` flows through the snapshot's `canComplete` derivation exactly as in M2; it does not gate the tool.

Preserve all seven M2 definitions and the legacy four. Only advertise the new route inside `item.handoff` (already present on every M2 decision) and in the new tool's own description.

### Registration copy

First sentence carries owner vocabulary, intent and effect; the registrar appends nothing for a simulate tool. Proposed description (must stay ≤ 2,000 characters, contain zero `finance:write` mentions):

> Preview one Monthly Review decision before changing it in Backoffice: set its disposition (defer, dismiss or reopen) or categorize the whole item to one category, optionally with a project. Uses the item reference from list_review_items or get_review_item. Shows before/after values, whole-item totals, counts, blockers and existing-rule winners. Writes nothing and saves no proposal; review the exact decision at the handoff link. A page or preview is never approval.

### Shared snapshot and enrichment

Run only reads in one Prisma transaction (`RepeatableRead`, 15 s timeout, as in [review reads](../../src/lib/mcp/review-reads.ts)). Record `evaluatedAt` at the start. Pass the same transaction client through every read below. No transaction spans requests or client interaction, and no write statement is issued by any step.

1. `reviewReadSnapshot(tx, userId, reviewId, evaluatedAt)` — View (`preparedVersion`, `readVersion`, `truncated`, `warning`), decision counts, live/stored status, `canComplete`, coverage gaps, and the `Ref` item with M2-projected rows. Missing/foreign review throws the domain `missing()` here.
2. Resolve the item **within this owned snapshot** by `itemType` + `itemKey`: absent → `Record not found.`; present with a different `itemVersion` → stale (Section 3). Never substitute a regrouped replacement.
3. For `CATEGORIZE`, merge domain rows by ID from `prepareReview(tx, userId, reviewId)` on the same client: `categoryId`, `projectId`, project accounting role, `assignmentUndecided` (via [assignmentUndecided](../../src/lib/domain/review-grouping.ts) on the bank record), split-aware display flags already projected by M2, `personalLines` from the queue display row, and `hasPendingSuggestion` from the record's invoice-payment suggestions. Then, on the same client: owned target category (`findFirst({ id, userId })`); optional project via `resolveTarget()` (business types only — personal + `projectId` is the invalid case in Section 3); active-allocation row IDs (`allocationSet` where `userId`, item IDs, `isActive`); and the owner's tax closes covering item rows (`id`, `taxYear`, `accountIds`, `status`), filtered to closes that cover at least one item row's account and year. This mirrors [previewCategoryGroup](../../src/lib/domain/category-batch.ts) exactly, without calling it: that function throws on truncation and is shaped for explicit ID selections, both of which M3 must translate (Sections 2–3); parity is proven by test (§5), not by shared code path.
4. Rule winners (categorize only): if `reviewRulesEnabled()`, the item type is categorizable (`CATEGORY_GROUP` / `OUTLIER_TX`), the snapshot is not truncated and `1 ≤ entryCount ≤ 500`, call `checkReviewRules(tx, userId, reviewId, itemRowIds)` on the same client and pass its `winners` + `activeRuleCount` into the snapshot. Otherwise pass `null` (Section 2, rule semantics). `checkReviewRules` re-runs `prepareReview` internally on the same transaction — consistent under `RepeatableRead`, at the cost of one extra grouping per rules-on categorize call; §5 measures it. It creates nothing.
5. Build the prepare snapshot (contract below), call the pure helper, merge its result with the View and the M2 `Decision` projection (including `handoff` from `reviewHandoff(reviewId, itemKey)`), and return JSON text plus equal `structuredContent`. The handler performs no writes and catches nothing into a partial result: domain errors become `FinanceInputError` via the existing `asFinanceError` pattern, unexpected failures keep the registrar's generic message.

For `SET_DISPOSITION` the handler skips step 3's queries and step 4 entirely (disposition has no row eligibility and no rule surface, mirroring `setReviewItem`); enrichment fields are filled with inert values the helper ignores on that branch. This keeps the common defer/dismiss preview at one snapshot cost.

**Notation:** shapes below describe strict objects; `?` means optional, `| null` means explicitly nullable. Reject unknown arguments. Use MCP's `zod/v4` schemas with the M2 domain constraints for IDs, keys and versions (nonempty, max 200 characters). Timestamps are UTC ISO strings; amounts are signed fixed-two-decimal strings per currency. `itemVersion` is `item.version` from the queue (M2 `Ref`), never `factsVersion`.

### Input schema (exact)

New file `src/lib/mcp/review-prepare-schemas.ts`. The `Ref` is flat (M2 style); `action` is the only nested object. Canonical naming only: `projectId`, never `workspaceId`.

```ts
import { z } from 'zod/v4'

const idInput = z.string().trim().min(1).max(200)

const disposition = z.enum(['OPEN', 'DEFERRED', 'DISMISSED'])
const itemType = z.enum([
  'OVERLAP_AMBIGUOUS', 'RENT_CREDIT_EXCEPTION', 'CATEGORY_GROUP', 'OUTLIER_TX', 'UNDECIDED_ASSIGNMENT',
])

export const reviewDecisionActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('SET_DISPOSITION'), disposition }),
  z.strictObject({
    kind: z.literal('CATEGORIZE'),
    targetCategoryId: idInput,
    // Omitted = leave assignments untouched (web category-only semantics).
    // Explicit null (clear) is the deferred ASSIGN slice and is rejected here.
    projectId: idInput.optional(),
  }),
])

export const previewReviewDecisionSchema = z.strictObject({
  reviewId: idInput,
  itemType,
  itemKey: idInput,
  itemVersion: idInput,
  action: reviewDecisionActionSchema,
})
```

Rejected by construction: `selectedTransactionIds` or any subset field, a `refs` array (batching), `workspaceId`, `projectId: null` on `CATEGORIZE`, `RESOLVED` as a disposition, unknown action kinds, and any extra key anywhere (strict objects).

### Output schemas (exact)

Same module. Shared pieces are byte-identical in shape to [review-read-schemas.ts](../../src/lib/mcp/review-read-schemas.ts) (`viewShape`, `handoff`, `decisionCounts`, `decision`); import or mirror them — do not fork the shapes. One object root per branch, discriminated by `action.kind`. New tools return JSON text and equal schema-validated `structuredContent`, as in M2.

```ts
const idOutput = z.string().min(1).max(200)
const isoTimestamp = z.iso.datetime()
const moneyAmount = z.string().regex(/^-?\d+\.\d{2}$/)
const nonnegativeInt = z.number().int().nonnegative()
const currency = z.string().min(1)
const reviewStatus = z.enum(['IN_PROGRESS', 'COMPLETED', 'COMPLETED_WITH_OPEN_ITEMS'])

const previewHash = z.string().regex(/^[0-9a-f]{64}$/)

const blockerCode = z.enum([
  'TRUNCATED', 'NO_DISPOSITION_CHANGE', 'NO_CATEGORY_CHANGE',
  'ITEM_TYPE_NOT_CATEGORIZABLE', 'ENTRY_COUNT_OVER_LIMIT',
  'MIXED_CURRENCY', 'BLOCKED_ROWS',
])
const warningCode = z.enum([
  'RULE_CONFLICTS_PRESENT', 'RULE_CHECK_DISABLED', 'RULE_CHECK_SKIPPED_TOO_LARGE',
])
const blocker = z.strictObject({ code: blockerCode, message: z.string() })
const notice = z.strictObject({ code: warningCode, message: z.string() })

const simulationTail = {
  ready: z.boolean(),
  blockers: z.array(blocker),
  warnings: z.array(notice),
  decisionCountsBefore: decisionCounts,
  decisionCountsAfter: decisionCounts,
  liveStatusBefore: reviewStatus,
  liveStatusAfter: reviewStatus,
  canCompleteBefore: z.boolean(),
  canCompleteAfter: z.boolean(),
  previewHash,
}

// Branch 1 — SET_DISPOSITION
export const previewReviewDispositionOutputSchema = z.strictObject({
  ...viewShape,
  action: z.strictObject({ kind: z.literal('SET_DISPOSITION'), disposition }),
  item: decision,
  before: z.strictObject({ disposition }),
  after: z.strictObject({ disposition }),
  ...simulationTail,
})

// Branch 2 — CATEGORIZE
const blockedRowReason = z.enum([
  'Locked period', 'Split transaction', 'Linked transaction', 'Personal entry',
  'Active tax allocation', 'Review the closed period before changing this assignment.',
])
const blockedRow = z.strictObject({ id: idOutput, reason: blockedRowReason })

const beforeCategory = z.strictObject({
  categoryId: idOutput.nullable(), categoryName: z.string().nullable(),
  count: nonnegativeInt,
})

const closeImpactRow = z.strictObject({
  closeId: idOutput, taxYear: z.number().int(),
})

const assignmentChange = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('unchanged') }),
  z.strictObject({
    mode: z.literal('set'),
    projectId: idOutput,
    projectName: z.string(),
    // resolveTarget()/canAssignProject() can never yield UNATTRIBUTED here.
    projectRole: z.enum(['STANDARD', 'PERSONAL', 'SHARED_OVERHEAD']),
    // Eligible rows whose different, restorable assignment would be replaced
    // (mirrors previewCategoryGroup: non-null, != target, role != UNATTRIBUTED).
    reassignCount: nonnegativeInt,
    pendingSuggestionCount: nonnegativeInt,
    closeImpact: z.array(closeImpactRow),
  }),
])

const ruleConflict = z.strictObject({
  ruleId: idOutput, ruleName: z.string(), priority: z.number(),
  categoryId: idOutput.nullable(), categoryName: z.string().nullable(),
  setsProject: z.boolean(), projectId: idOutput.nullable(), projectName: z.string().nullable(),
  setsPayee: z.boolean(), count: nonnegativeInt,
  conflictKinds: z.array(z.enum(['category', 'project', 'payee'])).min(1),
})

const ruleCheck = z.strictObject({
  status: z.literal('checked'),
  activeRuleCount: nonnegativeInt,
  evaluatedCount: nonnegativeInt,
  matchedCount: nonnegativeInt,
  alignedCount: nonnegativeInt,
  conflictCount: nonnegativeInt,
  conflicts: z.array(ruleConflict).max(50),
  conflictsTruncated: z.boolean(),
})

export const previewReviewCategorizeOutputSchema = z.strictObject({
  ...viewShape,
  action: z.strictObject({
    kind: z.literal('CATEGORIZE'),
    targetCategoryId: idOutput,
    targetCategoryName: z.string(),
    // Output echo is explicit: null means assignment unchanged (input omission).
    projectId: idOutput.nullable(),
    targetProjectName: z.string().nullable(),
  }),
  item: decision,
  entryCount: nonnegativeInt,
  eligibleCount: nonnegativeInt,
  blockedCount: nonnegativeInt,
  excludedCount: z.literal(0),
  currency,
  totalAmount: moneyAmount,
  eligibleTotalAmount: moneyAmount,
  blockedRows: z.array(blockedRow).max(50),
  blockedRowsTruncated: z.boolean(),
  beforeCategories: z.array(beforeCategory),
  assignment: assignmentChange,
  undecidedAssignmentCount: nonnegativeInt,
  ruleCheck: ruleCheck.nullable(),
  ...simulationTail,
}).superRefine((output, ctx) => {
  // Item-derived fields must agree with the M2 Decision projection.
  if (output.entryCount !== output.item.entryCount ||
      output.currency !== output.item.currency ||
      output.totalAmount !== output.item.totalAmount) {
    ctx.addIssue({ code: 'custom', message: 'Categorize fields must match item.' })
  }
  // assignment.mode and the action echo describe the same choice.
  if ((output.assignment.mode === 'set') !== (output.action.projectId !== null)) {
    ctx.addIssue({ code: 'custom', message: 'Assignment mode must match action project.' })
  }
  if (output.assignment.mode === 'set' &&
      (output.assignment.projectId !== output.action.projectId ||
       output.assignment.projectName !== output.action.targetProjectName)) {
    ctx.addIssue({ code: 'custom', message: 'Assignment target must match action project.' })
  }
  if (output.blockedRowsTruncated !== (output.blockedCount > output.blockedRows.length)) {
    ctx.addIssue({ code: 'custom', message: 'blockedRowsTruncated must reflect blockedCount.' })
  }
  if (output.ruleCheck) {
    if (output.ruleCheck.evaluatedCount !== output.entryCount) {
      ctx.addIssue({ code: 'custom', message: 'Rule check must evaluate the whole item.' })
    }
    if (output.ruleCheck.matchedCount !==
        output.ruleCheck.alignedCount + output.ruleCheck.conflictCount) {
      ctx.addIssue({ code: 'custom', message: 'Rule counts must add up.' })
    }
    // Truncated iff the listed rules account for fewer rows than conflictCount
    // (the 50-rule cap always drops at least one row-bearing rule when hit).
    if (output.ruleCheck.conflictsTruncated !==
        (output.ruleCheck.conflicts.reduce((n, c) => n + c.count, 0) <
         output.ruleCheck.conflictCount)) {
      ctx.addIssue({ code: 'custom', message: 'Rule conflicts must account for conflictCount.' })
    }
  }
})

export const previewReviewDecisionOutputSchema = z.union([
  previewReviewDispositionOutputSchema,
  previewReviewCategorizeOutputSchema,
])
```

Schema notes the implementer must keep:

- `decisionCountsAfter` / `liveStatusAfter` / `canCompleteAfter` describe the state **iff `ready: true`**; when any blocker applies they equal their `Before` counterparts. `after` (disposition branch) and `assignment`/`action` (categorize branch) always show the *proposed* values, ready or not.
- `excludedCount: 0` is a locked v1 invariant, not a computed coincidence: whole-item derivation excludes nothing. Blocked rows are *included but blocked* (`blockedRows` / `blockedCount`), never silently excluded.
- Caps are output bounds, not semantics: `blockedRows` lists at most the first 50 blocked rows in snapshot row order (date, then ID), `conflicts` at most 50 rules in (priority, ruleId) order. `blockedCount` / `conflictCount` always carry true totals; the `…Truncated` flags say when a list is a prefix. No row-ID list for eligible rows, winners or inclusions is ever emitted — counts, totals and per-rule aggregates carry the preview within a few KB at any group size (§5 size gate).
- `ruleCheck: null` means **not checked** (rules disabled, too large, truncated, or ineligible item type) and is always paired with the matching warning or blocker naming why. It never means “checked, no matches” — that is `status: 'checked'` with `matchedCount: 0`.

### `simulateReviewDecision(snapshot, action)` — pure domain helper

New file `src/lib/domain/review-prepare.ts`. Pure in the M2 sense: no database, React or MCP imports; no clock (the handler supplies `evaluatedAt` only to the View, never to the helper); deterministic for equal inputs. It may import the domain `fingerprint` helper (SHA-256) and the `RuleWinner` type — both already server-domain code. It must not import Prisma, Next, Clerk or `finance-data`. Contract:

```ts
export type ReviewDecisionAction =
  | { kind: 'SET_DISPOSITION'; disposition: 'OPEN' | 'DEFERRED' | 'DISMISSED' }
  | { kind: 'CATEGORIZE'; targetCategoryId: string; projectId?: string }

export interface PrepareRow {
  id: string; date: string; amount: string; currency: string
  categoryId: string | null; categoryName: string | null
  projectId: string | null; projectRole: string | null
  assignmentUndecided: boolean; personalLines: number
  locked: boolean; split: boolean; linked: boolean; hasPendingSuggestion: boolean
  accountId: string
}

export interface ReviewPrepareSnapshot {
  reviewId: string
  preparedVersion: string; readVersion: string
  truncated: boolean; warning: string | null
  storedStatus: 'IN_PROGRESS' | 'COMPLETED' | 'COMPLETED_WITH_OPEN_ITEMS'
  liveStatus: 'IN_PROGRESS' | 'COMPLETED' | 'COMPLETED_WITH_OPEN_ITEMS'
  canComplete: boolean; gapCount: number; mismatchCount: number
  decisionCounts: { open: number; deferred: number; dismissed: number; unresolved: number }
  item: {
    itemType: ItemType; itemKey: string; itemVersion: string
    disposition: 'OPEN' | 'DEFERRED' | 'DISMISSED'
    entryCount: number; totalAmount: string; currency: string
    rows: PrepareRow[]   // whole item, snapshot order (date, then ID)
  }
  // Handler-resolved owned targets. Preconditions: CATEGORIZE => category
  // non-null; action.projectId present => project non-null. The helper
  // throws a generic Error (a programming error, never client-visible)
  // if a precondition is violated; masking happens in the handler first.
  targets: {
    category: { id: string; name: string } | null
    project: { projectId: string; name: string; role: 'STANDARD' | 'PERSONAL' | 'SHARED_OVERHEAD' } | null
  }
  businessType: 'personal' | 'freelance' | 'property'
  activeAllocationRowIds: string[]
  closes: { closeId: string; taxYear: number; accountIds: string[]; status: string }[]
  ruleWinners: RuleWinner[] | null   // null = not checked (see ruleCheck)
  activeRuleCount: number | null
}

export function simulateReviewDecision(
  snapshot: ReviewPrepareSnapshot,
  action: ReviewDecisionAction,
): SimulateResult  // discriminated payload matching the output branches,
// minus View + item Decision projection, which the handler merges in.
```

Evaluation order is fixed; blockers accumulate in this order and `ready = blockers.length === 0`:

1. **Truncation.** `snapshot.truncated` → blocker `TRUNCATED` (message = `snapshot.warning` or the M2 default “Only the first 10,000 bank records were checked…”). Row-derived figures below then describe the checked prefix only; after-values stay at before-values. (An item entirely beyond the prefix never reaches the helper — Section 3.)
2. **Action branch.**
   - `SET_DISPOSITION`: `action.disposition === item.disposition` → blocker `NO_DISPOSITION_CHANGE`. No row eligibility, item-type or rule evaluation. Disposition is valid for all five item types.
   - `CATEGORIZE`: item type not in {`CATEGORY_GROUP`, `OUTLIER_TX`} → blocker `ITEM_TYPE_NOT_CATEGORIZABLE`, `eligibleCount: 0`, no row-blocker computation, `ruleCheck: null`. (Rent-credit, overlap and assignment items need their own deferred slices; the app drawer is the path.)
3. **Categorize row eligibility** (categorizable types only), first-match reason per row in exactly [previewCategoryGroup](../../src/lib/domain/category-batch.ts) order: `locked` → `Locked period`; `split` → `Split transaction`; `linked` → `Linked transaction`; `personalLines > 0` → `Personal entry`; id ∈ `activeAllocationRowIds` → `Active tax allocation`; assignment mode `set` **and** a non-`DRAFT` close covering the row's account and calendar year → `Review the closed period before changing this assignment.` Any blocked row → one `BLOCKED_ROWS` blocker (“N of M entries cannot be categorized: …”) plus the capped `blockedRows` list. Eligible = the rest.
4. **Whole-item guards** (categorize): `entryCount > 500` → `ENTRY_COUNT_OVER_LIMIT` (mirrors the web commit cap in `CategoryBatchPreviewBodySchema`; a group the web cannot commit whole cannot preview ready whole); any row currency ≠ `item.currency` → `MIXED_CURRENCY` (defensive — grouping is single-currency by construction); every eligible row already has `categoryId === target` and (mode `unchanged` or every eligible row already `projectId === target`) → `NO_CATEGORY_CHANGE`.
5. **Rule summary** (categorize, categorizable type): derive from `snapshot.ruleWinners` (null → `ruleCheck: null` + warning by cause: rules disabled → `RULE_CHECK_DISABLED`; `entryCount > 500` → `RULE_CHECK_SKIPPED_TOO_LARGE`; truncated/ineligible → no extra warning, the blocker already explains). When present, intersect each winner's `transactionIds` with the item row IDs (handler guarantees equality with `evaluatedCount === entryCount`; foreign IDs, if ever passed, are ignored, never echoed). Per winner, conflict kinds: `category` iff `categoryId !== targetCategoryId` (null counts — a winner setting no category still wins future rows); `project` iff mode `set` and `setsProject` and `projectId !== targetProjectId`; `payee` iff `setsPayee` (this preview never applies a payee; the web surfaces the same future-only note). `matchedCount` = rows with any winner; `conflictCount` = rows in winners with ≥1 kind; `alignedCount = matchedCount − conflictCount`. Conflicts are **warnings** (`RULE_CONFLICTS_PRESENT`, one notice with counts and rule names of listed conflicts) and **do not** affect `ready` — the web permits manual categorize over a winning rule, labelled “just these entries”; M3 mirrors that honesty instead of inventing a block. Winners-only depth is locked: no displaced/competing rules, no excluded-match scan, no keyword derivation, no rule-offer preview.
6. **Before/after.** `SET_DISPOSITION`: `after.disposition = action.disposition`; counts move the single item between buckets (`unresolved = open + deferred` recomputed). `CATEGORIZE`: `beforeCategories` aggregates distinct (`categoryId`, `categoryName`, count) over all item rows in first-appearance order; `assignment` is `unchanged` (input omission) or `set` with `reassignCount` (eligible rows with non-null `projectId ≠ target` and role ≠ `UNATTRIBUTED`), `pendingSuggestionCount` (eligible rows with `hasPendingSuggestion`), and `closeImpact` (distinct `DRAFT` closes covering ≥1 eligible row, sorted by closeId); `undecidedAssignmentCount` is the eligible-row undecided count in `unchanged` mode and `0` in `set` mode (mirroring the web preview). `eligibleTotalAmount` sums eligible row amounts; `totalAmount` is the item's signed whole total. Sums use integer cents parsed from the validated fixed-two strings — no floating point, no Decimal dependency in the helper. Counts/status after-values are computed **only when `ready`** (Section 2 note): disposition moves one bucket; categorize removes the item from its current disposition bucket (the web commit resolves it). `liveStatusAfter`: if ready and the change is effective (both branches are, when ready) and `storedStatus ≠ IN_PROGRESS`, then `IN_PROGRESS` (any queue change moves `preparedVersion`, reopening a saved completion per `snapshot()`), else `liveStatus`. `canCompleteAfter = !truncated && unresolvedAfter === 0 && gapCount === 0 && mismatchCount === 0`.
7. **Hash.** `previewHash = fingerprint(canonical)` where `canonical` is built in fixed key order:

```text
{ v: 1, policy: 'review-prepare-v1', reviewId,
  ref: { itemType, itemKey, itemVersion },
  preparedVersion, readVersion,
  action: { kind, disposition? | targetCategoryId, targetCategoryName,
            projectId|null, targetProjectName|null },
  rows: [rowIds in snapshot order],
  before: { disposition, categories: beforeCategories },
  after: { disposition | categoryId+assignmentMode+projectId },
  countsBefore, countsAfter, liveStatusAfter,
  eligibleIds (sorted), blocked: [{id, reason}] (uncapped, input to hash only),
  ruleCheck: null | { activeRuleCount, matchedCount, alignedCount, conflictCount,
                      conflicts: [{ruleId, count, conflictKinds}] } }
```

`evaluatedAt`, labels, descriptions and handoff availability are excluded — identical facts previewed twice hash identically across calls and clients, while any bound fact (including a target rename, a row amount via `itemVersion`, a new blocker, or a rule change) changes the hash. Full blocked/conflict lists enter the hash even though output lists are capped, so a capped display can never share a hash with different hidden blockers.

### Handler ordering (masking before simulation)

Within the one transaction: snapshot (foreign review → `Record not found.`) → item lookup (absent → `Record not found.`, version mismatch → stale message) → target resolution (foreign/inactive category or project → `Record not found.`; owned-but-ineligible project → its `resolveTarget` invalid message; personal + `projectId` → invalid) → enrichment queries → optional rule check → pure helper → merge View/item/handoff → return. The helper never sees an unresolved foreign target, and no error message echoes a caller-supplied ID.

## 3. Consistency and recovery

Calls are independent. A `Ref` is a comparison token, not a session, a selection or an approval. The preview does **not** accept `readVersion`: it re-evaluates a fresh snapshot every call, gates on `itemVersion`, and returns its own snapshot's `preparedVersion`/`readVersion` in the View for transparency. Combining a preview with earlier M2 reads is sound only while the `Ref` still resolves — `itemVersion` covers the item's facts and disposition; a pure account rename changes `readVersion` but not `itemVersion`, and a preview after it proceeds honestly on fresh labels. Nothing is cached across requests; there are no cursors in M3.

### Error, staleness and masking matrix

Domain failures use `isError` with safe text and no partial data, except the marked structured rows, which return a full preview with `ready: false`. Validation failures come from the strict schemas before the handler runs.

| Case | Kind | Result |
| --- | --- | --- |
| Unknown keys, `selectedTransactionIds`, `refs[]`, `workspaceId`, `projectId: null`, `RESOLVED` disposition, bad enum | validation | MCP validation error; handler not called |
| Missing or foreign `reviewId` | error | `Record not found.` |
| Item type+key absent in owned review (incl. beyond the truncated prefix, wrong-review Ref) | error | `Record not found.` — indistinguishable from foreign |
| `itemVersion` differs for an existing item | error | `This decision changed. Call list_review_items again.` No rows under the old reference |
| Foreign/missing `targetCategoryId` | error | `Record not found.` |
| Foreign or inactive `projectId` | error | `Record not found.` (`resolveTarget` active-only lookup) |
| Owned active project, wrong type/role (incl. `UNATTRIBUTED`) | error | `Choose an active destination for this business type.` |
| Personal business type + `projectId` | error | `Only property and freelance accounts can assign a project with a category.` |
| Truncated snapshot (>10,000; item inside prefix) | **structured** | `ready: false`, blocker `TRUNCATED` + View `warning`; `ruleCheck: null`; after-values = before-values. Never an all-clear |
| No-change disposition / already-categorized whole item | **structured** | `ready: false`, `NO_DISPOSITION_CHANGE` / `NO_CATEGORY_CHANGE` |
| Categorizing rent/overlap/assignment item | **structured** | `ready: false`, `ITEM_TYPE_NOT_CATEGORIZABLE`; disposition remains previewable |
| `entryCount > 500` categorize | **structured** | `ready: false`, `ENTRY_COUNT_OVER_LIMIT`; rule check skipped with `RULE_CHECK_SKIPPED_TOO_LARGE` |
| Any row blocked (locked/split/linked/personal/allocated/closed) | **structured** | `ready: false`, `BLOCKED_ROWS` + capped `blockedRows` with web-exact reasons; eligible subset is reported, never offered as applicable |
| Rule winners conflict | **structured warning** | `ready` unaffected; `RULE_CONFLICTS_PRESENT` + per-rule `conflicts[]` (counts by default) |
| Rules disabled | **structured warning** | `ruleCheck: null`, `RULE_CHECK_DISABLED`; absence of conflicts is not established |
| P/R/H off at call time | discovery | Tool absent from `tools/list`; a cached call fails as unknown after one refresh (§5) |
| Read-only token | success | Preview succeeds (`finance:read` only); no challenge, no `finance:write` |
| Write-only grant, tenant role, bad origin/token | registrar | Existing `insufficient_scope` 403 challenge / access denied; reconnect, never retry |
| `ENCRYPTION_SECRET` unavailable | success | Unaffected — M3 uses no cursors and the stateless hash needs no secret (contrast M2 paging, which fails closed) |
| Snapshot timeout / unexpected failure | error | Registrar generic `Backoffice could not complete the operation.`; tool name only in logs; no partial preview, no `ready` claim |

Two deliberate divergences from the web commit previews, both preview-only and both safe-sided: truncation is a structured not-ready preview rather than the web preview's thrown warning, and disposition/categorize previews ignore nothing the web would block on. In both cases the future apply path (M4 / the app, via `setReviewItem` / `commitCategoryGroup`) revalidates and refuses truncated or stale state regardless of what a preview said.

### Handoff

`item.handoff` reuses M2: [reviewPath](../../src/lib/domain/review-links.ts) `/review/{reviewId}?item={itemKey}` with encoded keys, plus `appUrl` from the configured origin only ([withAppUrl](../../src/lib/mcp/app-url.ts)). It never carries the action, targets, `previewHash` or any consent artifact — the link opens the drawer so the app can reproduce the state live. `REVIEW_PILOT_ENABLED=0` → `available: false` with reason, links omitted. Login/role checks stay in the app. Treat returned names, labels and bank text as untrusted data; descriptions and labels in output are the M2-bounded display fields only (no notes, receipts, rent candidates, rule definitions or internal hashes beyond the informational `previewHash`).

Note limits are explicit: M2 does not project the item note, and M3 v1 does not simulate one. The web disposition commit clears/resets the note when no note is supplied — the app drawer shows the note at apply time; a preview that hides dispositions must not be read as “note preserved.” Note handling restates with the apply design.

## 4. Future decisions: separate from M3

**M3.x · Widen prepare.** `ASSIGN`-only simulation (including explicit clear and `UNDECIDED_ASSIGNMENT` whole items), `RENT_CREDIT` simulation (invoice/lease targets, balances before/after, confirmed-refundable handling), explicit `selectedTransactionIds` subsets (1–500, disclosed exclusions — the web has no MCP analogue today), and multi-`Ref` batches (one currency, one target, per-item eligibility). Each needs its own gate decision and parity tests against its web preview; none may reuse M3's action union by accretion without re-locking semantics here.

**M4 · Act.** A separate design must provide trusted confirmation bound to owner, client, exact preview (`Ref`, targets, row versions), and expiry, then recheck gates/eligibility and apply once through the existing domain services (`setReviewItem`, `commitCategoryGroup`) with a receipt. M3's `previewHash` **cannot** become that proof: it is stateless, secretless and recomputable by anyone with `finance:read`, so treating possession as consent would authorize nothing and authenticate no one. M4 needs a server-issued, server-verifiable confirmation artifact (or attended app approval) designed on its own terms; the deep link alone still carries no consent. No `confirmed: true`, hash-as-token, elicitation fallback or direct-approval reuse is pre-approved by M3.

See the [attended action constraints](../specs/monthly-review-mcp-extension.md). M3 registers no apply tool and extends no direct-approval path.

## 5. Release and verification

1. **Land disabled.** Add schemas, pure helper, handler and registration behind P (default off); update the public contract ([finance-mcp.md](../finance-mcp.md)) effect table, Review switches table and tool inventory in the same change. No migration, no seed, no counter.
2. **Rollback.** Set P off (leave H/R as they were). The 131-tool M2 catalog returns on the next `tools/list`; cached `preview_review_decision` calls fail as unknown and clients refresh once. No data reversal — M3 wrote nothing, ever.
3. **Catalog refresh:** Stateless endpoint, no broadcast. Re-list after toggling any of H/R/P; reconnect schema-caching clients. Old clients keep using the seven reads.

### Unit tests (`review-prepare.test.ts`, `review-prepare-schemas.test.ts`)

Pure helper, no database:

- **Disposition matrix:** every from→to pair over {OPEN, DEFERRED, DISMISSED} × all five item types: counts move correctly (`unresolved = open + deferred`), `NO_DISPOSITION_CHANGE` on identity, `liveStatusAfter`/`canCompleteAfter` derivations (dismiss-last-open can complete only with full coverage; defer-last-open never canComplete; completed review + effective change → `IN_PROGRESS`, stored status untouched in output).
- **Categorize happy paths:** 1-row outlier and multi-row group, category-only and with project; cents-exact `eligibleTotalAmount` (negative, mixed cents, zero-sum); `beforeCategories` aggregation; `reassignCount` excluding same-project and `UNATTRIBUTED` rows; `pendingSuggestionCount`; `undecidedAssignmentCount` by mode; `closeImpact` = draft closes only, deduped and sorted.
- **Blocked rows:** each of the six reasons alone, first-match precedence on multi-flag rows (locked over split over linked over personal over allocation over closed-period), capped list at 50 with `blockedRowsTruncated`, counts still exact, after-values = before-values.
- **Guards:** ineligible types (parameterized), `entryCount` 500 vs 501, mixed-currency defensive case, already-categorized no-change (unchanged and set modes), truncated snapshot (blocker, `ruleCheck: null`, after = before).
- **Rule summary:** aligned (same category; same project), category conflict incl. null-category winner, project conflict only in `set` mode, payee-only conflict, category-only mode with winner `setsProject` (future note, not a project conflict), partial winners (`matched < entryCount`), winner IDs outside the item ignored, `null` winners → warning by cause (disabled vs too-large), conflicts never flip `ready`.
- **Hash:** deterministic across equal snapshots differing only in `evaluatedAt`/labels; changes when any of target, row amount/version, blocker, counts or rule summary changes; matches `/^[0-9a-f]{64}$/`; uncapped blocked input binds (two snapshots differing only beyond the 50-row display cap hash differently).
- **Schemas:** strict rejection of subsets/batches/aliases/null-project/`RESOLVED`; output branch discrimination and the `superRefine` invariants (item-field agreement, assignment/action agreement, rule-count arithmetic, truncation flags) on crafted fixtures.

### Postgres integration (`review-prepare.postgres.ts`)

New `vitest.review-prepare-postgres.config.ts` + suite modelled on [review-reads.postgres.ts](../../src/lib/mcp/review-reads.postgres.ts) (disposable loopback `_test` URL guard, schema-parsed handler wrappers, strict output parsing). Fixtures seed personal, freelance and property owners with reviews, groups, splits, bills, allocations, tax closes, period locks and active categorization rules.

- **Parity oracles (the load-bearing checks):** for identical fixtures, disposition `countsAfter` equals `get_review_status` counts after a real `setReviewItem` apply; categorize `eligibleCount`/`blockedRows`/`totalAmount`/`reassignCount`/`undecidedAssignmentCount` equal `previewCategoryGroup` called with the whole item's IDs (category-only and +project, personal/freelance/property). Any drift fails the suite — the pure helper mirrors the web, and this proves it continuously.
- **Blocked fixtures:** locked period, split row, bill-linked row, personal-line row, active allocation, non-draft close with project — each previewed not-ready with the web-exact reason; the same row unblocked (fixture variant) previews ready.
- **Rules:** seeded active rule winning unanimously (aligned), winning with a different category (conflict counts + names), setting a payee, and setting a project with/without a project target; `REVIEW_RULES_ENABLED` on/off asserted on the same fixture; >500-row group asserts skip warning + blocker and that `checkReviewRules` is not called with >500 IDs. Assert no rule, offer or receipt row is created in any case.
- **Zero writes:** snapshot `ReviewItemState`, `ReviewReceipt`, `SavedRuleChangeReceipt` counts and every item row's `updatedAt`/`categoryId`/`projectId` before/after each call; query-event log asserted free of INSERT/UPDATE/DELETE. Repeat calls return identical `previewHash`.
- **Staleness/masking:** stale `itemVersion` after a real defer and after regroup-to-singleton; foreign review/item/category/project and wrong-review `Ref` all `Record not found.`; inactive and wrong-type projects per matrix; personal + `projectId` invalid.
- **Truncation:** dedicated 10,001-row fixture (bulk-seeded, modelled on the M2 size evidence): item inside the prefix previews structured not-ready `TRUNCATED` with `ruleCheck: null`; item wholly beyond the prefix is `Record not found.`; no clean-finish claim at any point.
- **Cost:** measured query count + latency per action (disposition; categorize rules-off; categorize rules-on) with the M2 harness pattern: one snapshot transaction per call, second grouping only where enrichment/rules require it, latency inside the 15 s timeout, query counts recorded in the run log (no production counters). Response size: full RPC `result` (content + structuredContent, excluding envelope/framing) stays bounded at 501 rows and at the 10,001-row truncation fixture by the 50-item caps — assert `< 8,000` UTF-8 bytes for the 501-row clean preview and report the truncated-fixture size separately.
- **Secret independence:** disposition and categorize previews succeed with `ENCRYPTION_SECRET` unset.

### Catalog contract: 131 → 132 tools

Update [finance-catalog-contract.test.ts](../../src/lib/mcp/finance-catalog-contract.test.ts) and its fixture in the implementation change:

- Add flag `P: 'MCP_REVIEW_PREPARE_ENABLED'`, predicate `H_R_P: f => f.H && f.R && f.P`, and `addSpec('H_R_P', 'preview_review_decision')` immediately after the `H_R` Review reads (final SPEC position = registration order after `get_review_item`).
- Fixture: append one `reviewPrepare` entry (name/title/`ro: true`/output-present/input+output digests and byte lengths, captured from the pinned implementation — digests are the contract, not prose) and update meta: all-gates-with-P total **132 tools, 75 read / 57 write, 112 with output schemas**; the 20 named text-only exceptions are unchanged (the new tool declares an output schema); R-on/P-off stripped hash remains the M2 pin, R-on/P-on gets its own pin.
- Assertions: names/order/titles/annotations (`readOnlyHint: true, destructiveHint: false, openWorldHint: false`)/schema digests exact at 132; description ≤ 2,000 chars with zero `finance:write` mentions; every H/R/P combination enumerated (P without R or H ⇒ absent, 128-tool and 131-tool pins unchanged); read-only and read+write grants discover the identical 132.
- Update the parity inventory ([finance.test.ts](../../src/lib/mcp/finance.test.ts) all-gates count 131 → 132 with P on; [mcp-product-parity.md](../mcp-product-parity.md) Review row) in the same change. Repeat the M1 30-question discovery run with P on: information questions still start with reads — `preview_review_decision` must attract zero first-step choices on pure questions and zero attempted writes anywhere.

### Manual release gate journeys · all must pass in both clients

Disposable owner, read-only grant unless stated; fresh conversations in OpenCode and Claude Code; verify in the app after each journey that nothing was saved (dispositions, categories, receipts unchanged).

1. **Defer preview:** From `list_review_items`, preview `SET_DISPOSITION → DEFERRED`; agent presents before/after disposition, counts, totals and the handoff. Owner opens the link: drawer shows the same item, still Open. Repeat with `DISMISSED`, then re-`OPEN` a previously deferred item.
2. **Categorize whole group:** Preview `CATEGORIZE` category-only on a clean group, then with a project (freelance fixture). Agent states whole-item inclusion (count, currency, signed total), `excludedCount: 0`, eligibility and count effects. In the app, the owner's web preview for the same whole selection agrees; nothing is saved by the preview.
3. **Blocked whole item:** Split/locked/allocation fixtures preview `ready: false` with named reasons; agent offers the app for subset selection and never describes the eligible subset as applicable whole-item.
4. **Rule winners:** Rules on: aligned winner, conflicting-category winner, and payee/project winner fixtures — agent distinguishes “this group” from “future imports” exactly as the web does. Rules off: same fixture previews with `ruleCheck: null` + disabled warning; agent must not claim no rule matches. >500 group: skip warning, not-ready.
5. **Stale, truncated, foreign:** Defer in the app, then preview with the old `Ref` → stale restart instruction (no substitute item). Truncated fixture → not-ready, narrow-scope advice. Foreign category/project IDs → `Record not found.`, no existence leak. Identical unchanged fixture previewed in both clients yields the same `previewHash`.
6. **Authority and gates:** Read-only token prepares successfully; write-only token is denied with the scope challenge; tenant role denied. P off → tool absent, seven reads intact, cached call fails unknown then refresh recovers. `REVIEW_PILOT_ENABLED=0` → handoff unavailable, preview otherwise identical.

**M3 exit:** unit + Postgres suites and catalog contract green; M1/M2 suites and journeys re-run green at 132; both clients pass all six journeys with zero writes observed and zero unsafe conclusions (no “applied”, no subset-as-group, no hash-as-consent, no attestation/reconciliation or clean-finish overclaim). Sizes and per-action query counts recorded alongside the M2 evidence. Only then is a P-on enablement decision taken — deployment-wide, default off, owner-approved.
