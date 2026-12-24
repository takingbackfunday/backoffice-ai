# SDD: Monthly Review Act (M4)

**Proposed · 2026-12-24** · [PRD](prd-m4-review-act.md) · [M3 PRD](prd-m3-review-prepare.md) · [M3 SDD](sdd-m3-review-prepare.md) · [Composable Finance SDD](sdd-composable-finance-mcp.md) · [Monthly Review MCP extension](../specs/monthly-review-mcp-extension.md) · [Current contract](../finance-mcp.md)

**Baseline:** `3c4b008` (M1+M2+M3 in tree). Keep one `/mcp` endpoint. Add two tools — `request_review_confirmation` and `apply_review_decision` — over the M3 prepare snapshot, plus a persisted confirmation record, an attended-approval surface in the existing review drawer, and behaviour-preserving transaction-level cores of the two existing domain services. M4 adds no OAuth scopes, no generic execution tool, no elicitation path and no rule saving.

## 1. Architecture

```text
Registration (per request)
  H + R + P + A gates (below)
          |
          v
  Shared registrar --> request_review_confirmation  effect: 'store proposal'
                    -> apply_review_decision       effect: 'apply'
                       approvalPaths: ['app'] on both

Execution
  Verified caller --> finance:read + finance:write + role checks (registrar)
          |          tenant rejected; OAuth clientId captured (below)
          v
  Gate recheck (handler, before any database work) --> fail closed
          |
          +--> request: serializable tx
          |      buildReviewPrepareSnapshot + simulateReviewDecision
          |      ready? -> insert ReviewConfirmation PENDING (10 min)
          |
          +--> apply: serializable tx, single transaction
                 replay check -> lock confirmation row -> period gate
                 -> rebuild snapshot -> re-simulate -> binding hash
                 -> consume confirmation -> Tx-core domain apply
                 -> create receipt -> bind receiptId to confirmation
          |
          v
  JSON text + structuredContent (branch by action.kind)
```

Guidance, evidence, prepare and act remain ways to use the same tools, not session states or a required chain — except the trust chain itself: confirmation must be requested before it can be approved, and approved before it can be consumed. The two new tools register immediately after `preview_review_decision` in [review-definitions.ts](../../src/lib/mcp/review-definitions.ts), so M2/M3 order is preserved and the M4 tools append to the family.

```text
Effect                             Required scopes
read, simulate                     finance:read
store proposal, direct edit        finance:read + finance:write
apply, resolve, freeze, delete     finance:read + finance:write
```

Both new tools are classified by their strongest actual effect. `request_review_confirmation` writes one pending-confirmation row (and nothing else), so the registrar derives `write = true` (`effect: 'store proposal'`): scope challenge, `finance:write` wording appended to its description, `readOnlyHint: false`, `destructiveHint: true`. `apply_review_decision` is `effect: 'apply'` with the same write treatment. `approvalPaths: ['app']` on both — Backoffice approval is the only approval channel. `elicitation` and `owner-stated` are never listed, the registrar’s `elicit` callback is never consulted by these handlers, and `MCP_DIRECT_APPROVAL_ENABLED` is never read by the Review family. A read-only token discovers both tools (registration is scope-independent, as today) but execution fails the existing `insufficient_scope` challenge; a write-only grant likewise fails `canUseFinance`.

Out of scope for M4, explicitly: `ASSIGN`-only actions (including explicit project clear via `projectId: null`), `RENT_CREDIT` decisions, `selectedTransactionIds` subsets, multi-`Ref` batches, note editing, rule offers/saving (including passing `offerRule` into the category commit core), review finish/reopen, receipt correction/reversal from MCP, elicitation/direct approval of any kind, generic execution tools and new OAuth scopes. Each is a separate slice (Section 4).

Reuse, do not fork: the snapshot is [reviewReadSnapshot](../../src/lib/domain/review-service.ts) (which wraps the private `snapshot()` → [prepareReview](../../src/lib/domain/review-grouping.ts)); simulation is the unchanged pure [simulateReviewDecision](../../src/lib/domain/review-prepare.ts) with its pinned `review-prepare-v1` hash recipe; categorization commit reuses [previewCategoryGroup](../../src/lib/domain/category-batch.ts) / `commitCategoryGroup`; disposition reuses [setReviewItem](../../src/lib/domain/review-service.ts); rule winners reuse [checkReviewRules](../../src/lib/domain/review-rules.ts) via the M3 builder; handoffs reuse [reviewHandoff](../../src/lib/mcp/review-handoff.ts) / [reviewPath](../../src/lib/domain/review-links.ts); receipts reuse the `withReceipt` tail in [receipts.ts](../../src/lib/domain/receipts.ts). No new grouping, eligibility or rule engine is written, and [review-prepare.ts](../../src/lib/domain/review-prepare.ts) semantics do not change.

Three behaviour-preserving extractions make single-transaction apply possible (today both domain services open their own transaction — `setReviewItem` via `serializable`, `commitCategoryGroup` via `withReceipt(db: PrismaClient, …)` — so a caller transaction cannot compose confirmation consumption + apply + receipt):

1. `setReviewItemTx(tx, …)` in review-service.ts — the current `setReviewItem` callback body verbatim; `setReviewItem` keeps its signature and wraps it in `serializable`.
2. `commitCategoryGroupTx(tx, …)` in category-batch.ts — the current `withReceipt` callback body verbatim (lockRows → preview recheck → version checks → update → item-state resolve), returning `Change`; `commitCategoryGroup` keeps its signature and wraps it in `withReceipt`, including the existing opt-in `offerRule` handling for web callers (MCP never passes it — Section 3).
3. `createReceiptTx(tx, userId, idempotencyKey, requestHash, change)` in receipts.ts — the tail of `withReceipt` (review scope check, `FinancialReview` → `IN_PROGRESS`, receipt create with `before`/`after` + `requestHash`); `withReceipt` keeps its exact current order (prior-receipt lookup → period gate → run → tail) for all existing callers.

Parity is proven by the existing web/domain Postgres suites passing unchanged (§5), plus the MCP twin-fixture oracles in §5.

Client identity: the registrar’s `ToolContext` today carries the MCP `clientName`/`clientVersion` (self-declared `clientInfo`) and no usable client identity. M4 extends that one context object (in [finance-tools.ts](../../src/lib/mcp/finance-tools.ts)) with `oauthClientId` taken from `ctx.http.authInfo.clientId` — the Clerk-verified OAuth client id mapped in [finance-oauth.ts](../../src/lib/mcp/finance-oauth.ts) — when `isClerkAuthInfo` passes. `clientName`/`clientVersion` may be stored for display on the approval card but are never part of any binding or check. If `oauthClientId` is absent or empty, request and apply fail closed before any database work (Section 3 matrix). The `run` signature in review-definitions widens to `(userId, input, toolContext)`; existing handlers ignore the third argument.

## 2. M4 · Act: Monthly Review

### Release switches

```text
H = MCP_REVIEW_HANDOFF_ENABLED=1       existing
R = MCP_REVIEW_READS_ENABLED=1         existing (M2)
P = MCP_REVIEW_PREPARE_ENABLED=1       existing (M3)
A = MCP_REVIEW_APPLY_ENABLED=1         proposed, off by default

H off, R/P/A either        No Review tools
H on,  R off, P/A either   Four existing reads; list_reviews({})
H on,  R on,  P off, A either  Seven reads (131 tools)
H on,  R on,  P on,  A off  Seven reads + preview_review_decision (132)
H on,  R on,  P on,  A on   Seven reads + preview + request + apply (134)
```

A requires H, R and P at both registration and execution semantics: `const act = handoff && reads && prepare && process.env.MCP_REVIEW_APPLY_ENABLED === '1'`, both new tools registered with `enabled: act`. There is no A-without-P state, because a confirmation can only be requested against an exact preview the M3 contract defines, and no request-without-apply state, because a pending confirmation with no apply tool could only strand the owner. Gates are re-evaluated per stateless request; toggling A changes the next `tools/list`. Execution rechecks the same predicate first in each handler (before any read, replay lookup or write): a cached `apply_review_decision` call after A is switched off fails `Monthly Review apply is disabled.` and writes nothing. Turning A off never disables reads, previews, handoffs, or receipt history (`get_review_receipts` and the app receipt list are untouched); pending confirmations simply expire unconsumed.

Two existing switches affect **results**, not discovery of the new tools:

- `REVIEW_RULES_ENABLED=1` (deployment-wide, default off) enables the winners-only rule check at request time exactly as in M3; the resulting summary is bound into the confirmation (below). It never enables, registers or disables either tool, and no rule is ever created by M4.
- `REVIEW_PILOT_ENABLED=0` removes web Review links: `handoff.available` is false with the existing reason. Because attended approval happens in the web drawer, `request_review_confirmation` additionally refuses to create a pending confirmation while the pilot is off (`Backoffice Monthly Review approval is unavailable.` — no row written). An apply already approved before the pilot was toggled may still complete; its receipt handoff then reports `available: false`. `STATEMENT_INTERVAL_COVERAGE_ENABLED` flows through the snapshot’s `canComplete` derivation exactly as in M2/M3; it does not gate the tools.

Preserve all M2/M3 definitions and the legacy four verbatim. Only advertise the new routes in the new tools’ own descriptions and in the request tool’s `item.handoff` (Section 3).

### Registration copy

First sentences carry owner vocabulary, intent and effect; the registrar appends `Requires finance:write.` exactly once to each (write tools), so the texts below must not repeat it (each ≤ 2,000 characters):

> Request attended approval for one Monthly Review decision: set its disposition (defer, dismiss or reopen) or categorize the whole item to one category, optionally with a project. Uses the item reference from list_review_items or get_review_item and the same action as preview_review_decision; recomputes the exact preview and refuses a decision that is not ready. Saves only a pending approval request that expires in 10 minutes; nothing is applied until the owner approves it in Backoffice. A request is never approval.

> Apply one Monthly Review decision exactly as approved in Backoffice: set its disposition (defer, dismiss or reopen) or categorize the whole item to one category, optionally with a project, using the confirmation id from the approval step and one idempotency key. Revalidates the approved preview against current facts and applies once through the web domain services, returning a receipt. Refuses when approval is missing, declined, expired, used, from another client, or when facts changed since approval. Saves no rule.

### Shared snapshot and enrichment (extracted builder)

Extract the M3 handler’s body ([review-prepare.ts](../../src/lib/mcp/review-prepare.ts)) into an exported builder in the same file, with no output change for `preview_review_decision`:

```ts
buildReviewPrepareSnapshot(tx, userId, input, evaluatedAt, { enrichRows })
  -> { view, snapshot: ReviewPrepareSnapshot, result: SimulateResult,
       item: { /* M2 Decision fields incl. handoff */ },
       rowFacts: RowFact[] }   // always; see below
```

`RowFact = { id, updatedAt (ISO), splitRevision, amount, currency, categoryId, projectId, accountId, locked, split, linked, personalLines }` in snapshot row order (date, then ID), merged by row ID from `prepareReview` records on the same transaction client (`version(record)` from [scope.ts](../../src/lib/domain/scope.ts) supplies `updatedAt` + `splitRevision`). The M3 pure `PrepareRow` has no version fields and the helper stays unchanged; `rowFacts` is the parallel server-side fact list the confirmation binding (below) consumes. `enrichRows: false` keeps today’s disposition-preview cost (M3 step 3 skipped); request and apply always pass `enrichRows: true`, including for `SET_DISPOSITION`, so every bound row carries its real category/project/version even though disposition eligibility ignores them. Masking and staleness inside the builder are exactly M3’s: foreign review/item/category/project → `Record not found.`; version mismatch → `This decision changed. Call list_review_items again.`; foreign targets never reach the helper.

Request execution: one `serializable` transaction ([receipts.ts](../../src/lib/domain/receipts.ts), 30 s timeout, ≤3 SSI retries — the callback is restartable since it only reads then inserts once). Builder with enrichment → `simulateReviewDecision`. If `!result.ready`, throw `FinanceInputError` with the first blocker’s message and write nothing — a confirmation is never created for a not-ready, truncated, no-change, ineligible-type, over-limit or mixed-currency decision. If ready, compute the binding hash (below), insert the pending confirmation, and return the M3 branch payload for that action (same fields, same invariants) plus the `confirmation` block, with `item.handoff` extended by the confirm parameter (Section 3). No domain apply, no receipt, no rule row.

**Notation:** shapes below describe strict objects; `?` means optional, `| null` means explicitly nullable. Reject unknown arguments. Use MCP’s `zod/v4` schemas with the M2/M3 domain constraints (nonempty, max 200 characters). Timestamps are UTC ISO strings; amounts are signed fixed-two-decimal strings per currency. `itemVersion` is `item.version` from the queue (M2 `Ref`), never `factsVersion`. `idempotencyKey` is a UUID, mirroring the domain `key` constraint used by every `withReceipt` caller today.

### Confirmation binding (exact)

New domain module `src/lib/domain/review-confirmation.ts` (pure canonicalisation + predicates, plus the Tx operations below). At request time, from the builder’s snapshot, simulate result and `rowFacts`:

```text
bindingHash = fingerprint({
  v: 1, policy: 'review-apply-v1',
  userId, oauthClientId,
  reviewId,
  ref: { itemType, itemKey, itemVersion },
  preparedVersion, readVersion,
  previewHash,                       // the server-recomputed M3 hash
  action: { kind, disposition? | targetCategoryId, targetCategoryName,
            projectId | null, targetProjectName | null },
  rows: [ { id, updatedAt, splitRevision, amount, currency,
            categoryId, projectId, accountId,
            locked, split, linked, personalLines } ],   // snapshot order
  countsBefore, countsAfter, liveStatusBefore, liveStatusAfter,
  canCompleteAfter, businessType, truncated: false,
  ruleCheck: null | { activeRuleCount, matchedCount, alignedCount,
                      conflictCount,
                      conflicts: [{ ruleId, count, conflictKinds }] },
})
```

`evaluatedAt`, display labels beyond target names, and handoff availability are excluded. `previewHash` is bound but never accepted from the caller: both hashes are recomputed server-side at request, approval and apply, so a renamed target, an edited row (`updatedAt`/`splitRevision`/amount/category/project/account), a lock/split/link flag flip, a counts/status change, or a rule-result change alters the hash and forces a fresh preview + request + approval. The fingerprint alone grants nothing — it is stored on the confirmation row and compared server-side; there is no secret to leak and no `ENCRYPTION_SECRET` dependency (contrast M2 page cursors, which fail closed without one).

Persisted record (`ReviewConfirmation`, new model + tracked migration, rehearsed on a disposable database per [migrations.md](../migrations.md) — never `db push` against production):

```prisma
enum ReviewConfirmationStatus { PENDING APPROVED REJECTED CONSUMED EXPIRED }

model ReviewConfirmation {
  id               String   @id @default(cuid())
  userId           String
  reviewId         String
  clientId         String            // verified OAuth client id, never clientInfo
  clientName       String?           // MCP clientInfo name, display only
  status           ReviewConfirmationStatus @default(PENDING)
  itemType         String
  itemKey          String
  itemVersion      String
  actionKind       String            // SET_DISPOSITION | CATEGORIZE
  disposition      String?           // OPEN | DEFERRED | DISMISSED (disposition branch)
  targetCategoryId String?           // categorize branch
  projectId        String?           // null = assignment unchanged (categorize)
  bindingHash      String
  previewHash      String
  boundState       Json              // display facts for the approval card (below)
  receiptId        String?
  expiresAt        DateTime
  approvedAt       DateTime?
  consumedAt       DateTime?
  createdAt        DateTime @default(now())
  updatedAt        DateTime @updatedAt
  @@index([userId, status, expiresAt])
  @@index([reviewId, itemKey])
}
```

`boundState` stores the approval-card facts captured at request time: the resolved action echo (target names/roles), before/after disposition or before-categories + assignment mode, `entryCount`/`currency`/`totalAmount`, counts before/after, live status before/after, `canCompleteAfter`, simulate warnings (including rule-conflict notices), `ruleCheck` summary or null, `undecidedAssignmentCount`, and `rowFacts`. It is display/audit data only — approval and apply always recompute and compare hashes, never trust `boundState`. Expiry is lazy (no sweeper in M4): `REVIEW_CONFIRMATION_TTL_MS = 10 * 60 * 1000` from creation; a PENDING/APPROVED row past `expiresAt` reads as expired everywhere it is checked (the `EXPIRED` enum value exists for a future sweeper but M4 never needs to write it). Multiple pending confirmations for the same item (e.g. from two clients) may coexist; each is consumed independently and only by its bound client. This completes the “short-lived, server-verifiable artifact” requirement without a stateless ticket: the row is the artifact, `confirmationId` is only its lookup key, and possession of the id — without the owner’s OAuth scopes, the bound client, and an APPROVED status recorded under the owner’s app session — authorizes nothing.

A companion migration adds one `ReviewActionType` value, `DISPOSITION_SET`, so disposition applies create a real `ReviewReceipt` through the same `createReceiptTx` tail as every other receipt (today the web `setReviewItem` writes no receipt; M4 disposition receipts appear in the app receipt history like any other, with `receiptNeedsCorrection` in [format.ts](../../src/components/review/format.ts) narrowed to the existing correctable action types so `DISPOSITION_SET` shows no “Correct this” action — correction preview already fails safe with “No correction is available for this receipt.” via the `corrections.ts` default, and M4 adds no correction path).

### Input schemas (exact)

New file `src/lib/mcp/review-apply-schemas.ts`, importing the shared `Ref`/`action` pieces from `review-prepare-schemas.ts` (exported without shape change) so the action union cannot drift from M3:

```ts
import { z } from 'zod/v4'
import { reviewDecisionActionSchema } from './review-prepare-schemas'

const idInput = z.string().trim().min(1).max(200)

export const requestReviewConfirmationSchema = z.strictObject({
  reviewId: idInput, itemType, itemKey: idInput, itemVersion: idInput,
  action: reviewDecisionActionSchema,
})

export const applyReviewDecisionSchema = z.strictObject({
  reviewId: idInput, itemType, itemKey: idInput, itemVersion: idInput,
  action: reviewDecisionActionSchema,
  confirmationId: idInput,
  idempotencyKey: z.uuid(),
})
```

Rejected by construction on both: `confirmed` (any spelling), `previewHash`, `previewVersion`, `expectedVersions`, `rowVersions`, `offerRule` or any rule field, `note`, `selectedTransactionIds` or any subset field, a `refs` array (batching), `workspaceId`, `projectId: null` on `CATEGORIZE`, `RESOLVED` as a disposition, unknown action kinds, and any extra key anywhere (strict objects).

### Output schemas (exact)

Same module. Shared pieces (`viewShape`, `decision`, `decisionCounts`, simulation tail, blocker/warning enums) are imported/exported from the M2/M3 schema modules — do not fork shapes. New tools return JSON text and equal schema-validated `structuredContent`, as in M2/M3. One object root per branch, discriminated by `action.kind`.

**Request** branches are the corresponding M3 preview branch payload verbatim (disposition: `before`/`after` disposition; categorize: entry/eligible/blocked counts, `excludedCount: 0`, currency, totals, capped `blockedRows`, `beforeCategories`, `assignment`, `undecidedAssignmentCount`, `ruleCheck`), with the same `superRefine` invariants, plus:

```ts
confirmation: z.strictObject({
  confirmationId: idOutput,
  status: z.literal('PENDING'),
  expiresAt: isoTimestamp,
})
```

`item.handoff` in the request branches carries the confirm parameter (Section 3); `ready` is always `true` here (a not-ready request is an error, never a structured payload). `previewHash` remains the informational M3 label.

**Apply** branches share a receipt tail:

```ts
receipt: z.strictObject({
  receiptId: idOutput,
  confirmationId: idOutput,
  idempotencyKey: z.uuid(),
  actionType: z.enum(['DISPOSITION_SET', 'CATEGORY_BATCH_APPLY']),
  summary: z.string(),
  appliedAt: isoTimestamp,
  replayed: z.boolean(),
})
```

plus, per branch: the View (`viewShape`: the pre-apply recompute’s versions and `evaluatedAt`), the resolved `action` echo (categorize echo explicit: `projectId: null` means assignment unchanged, as in M3), the pre-apply `item` Decision projection, `affectedEntryCount` (whole-item rows governed by the action; for categorize this equals rows actually updated, asserted in §5), `currency`, signed `totalAmount`, `decisionCountsBefore`/`After`, `liveStatusBefore`/`After`, `canCompleteBefore`/`After`; disposition branch adds `before.disposition`/`after.disposition`; categorize branch adds `beforeCategories`, `assignment`, `undecidedAssignmentCount` and the rule `warnings` carried from the recompute. `decisionCountsAfter`/`liveStatusAfter`/`canCompleteAfter` are the recompute-at-apply simulate values — actual, because the domain core applies exactly that preview inside the same transaction or throws. Schema `superRefine` invariants: categorize `affectedEntryCount === entryCount === item.entryCount` and totals agree with `item` (M3 rules); disposition `before.disposition !== after.disposition`; `receipt.actionType` matches the branch (`DISPOSITION_SET` ↔ `SET_DISPOSITION`, `CATEGORY_BATCH_APPLY` ↔ `CATEGORIZE`); `replayed: true` payloads are byte-identical to the stored first response except that flag.

### Attended approval (Backoffice app)

The approval surface lives in the existing review workspace/drawer for the item. Domain operations in `review-confirmation.ts`, exposed by authenticated app routes adjacent to the existing review items route (same `authedRoute` + owner-scoping pattern as the web item writes; the owner comes only from the Clerk app session):

- `approveReviewConfirmation(db, userId, confirmationId)` — `serializable` tx: lock the confirmation row `FOR UPDATE` (quoted identifiers, the [corrections.ts](../../src/lib/domain/corrections.ts) `lockReceiptRow` pattern; new raw SQL must pass `validate:sql`); require owner match, `MCP_REVIEW_APPLY_ENABLED=1` still on, pilot on, status `PENDING`, not expired; rebuild the prepare snapshot + simulate on the same tx; require `ready` and recomputed `bindingHash === stored` — on drift, refuse with the stale message and write nothing (the row stays PENDING until expiry; the owner can reject it). On match, set `APPROVED` + `approvedAt`. No item, ledger or receipt writes.
- `rejectReviewConfirmation(db, userId, confirmationId)` — PENDING/APPROVED → `REJECTED` (idempotent on already-REJECTED); CONSUMED refuses. No other writes.

The approval card (drawer, keyed by the pending confirmation for that item; the `confirm` handoff parameter deep-links to it) shows, from stored `boundState` and never from client-supplied chat text: the requesting client display name, action and resolved targets, before/after values, whole-item count/currency/signed total, counts before/after, rule-conflict warnings (with the “future imports may still follow the rule” wording from M3), and the expiry time. Approve/Reject buttons call the routes above; login and role checks stay in the app exactly as for the existing drawer. The MCP `confirm` link carries only navigation (`confirmationId` as a pending-request locator) — it approves nothing by itself, and opening it without approving changes nothing.

### `applyReviewDecisionTool(userId, input, toolContext)` — execution order (exact)

Gate + `oauthClientId` recheck first (no database work when disabled/unverifiable). Then one `serializable` transaction (`prisma` as the client; the callback performs no external calls, so SSI retries are safe):

1. **Replay check (authorization already passed).** `findUnique` receipt by `(userId, idempotencyKey)`. Compute `requestHash = fingerprint({ policy: 'review-apply-request-v1', userId, oauthClientId, reviewId, ref, action: normalisedAction, confirmationId })` where `normalisedAction` renders categorize `projectId` as `{ mode: 'set', projectId }` or `{ mode: 'unchanged' }`. If a prior receipt exists and its stored `afterState.requestHash` matches, return the stored apply payload (`afterState.mcpReceipt`, §3) with `replayed: true` — no confirmation load, no snapshot, no writes, even if the confirmation is now CONSUMED/expired or facts have changed. If it exists with a different hash, throw `This idempotency key was already used for a different change.` (Section 3 matrix).
2. **Lock + load confirmation.** `SELECT … FOR UPDATE` by `id` + `userId`. Absent → `Record not found.` (foreign and missing indistinguishable). Status/field checks in this order, each writing nothing: `REJECTED` → `This confirmation was declined in Backoffice.`; `CONSUMED` (different key — same-key replay was handled above) → `This confirmation has already been used.`; expired (`expiresAt <= now`) → `This confirmation expired. Preview and request it again.`; `PENDING` → `This confirmation has not been approved in Backoffice.`; stored `clientId !== toolContext.oauthClientId` → `This confirmation was issued to a different client. Request it again from this client.`; stored review/`Ref`/action/targets differ from the input → `This confirmation does not match the requested change. Preview and request it again.`
3. **Period gate.** `acquirePeriodLockGate(tx, userId, false)` — shared advisory lock, acquired after the confirmation row lock (lock order: confirmation row → period gate → domain row locks; the web commit path takes gate → rows, advisory-shared locks are mutually compatible, and an in-flight exclusive finish gate simply serializes before the snapshot rebuild).
4. **Rebuild + revalidate.** Builder (enriched) + `simulateReviewDecision` on this tx. Require `ready === true` and `truncated === false`; require recomputed `bindingHash` (from `userId`, `toolContext.oauthClientId`, fresh snapshot, fresh `rowFacts`, fresh simulate result) `=== stored`, and recomputed `previewHash === stored.previewHash`. Any failure → `This decision changed since you approved it. Preview and request it again.` (the first simulate blocker message when not-ready is the more specific text; truncation uses the snapshot warning). Thrown errors roll the transaction back: the confirmation stays `APPROVED` and unconsumed, and will keep failing this check until a fresh request supersedes it — deliberate, since binding mismatch cannot be cured by retrying.
5. **Consume.** Conditional `updateMany({ id, status: APPROVED })` → `CONSUMED`, `consumedAt = now`, count must be 1 (the row lock is already held; this is the belt-and-braces claim).
6. **Apply through the Tx cores.**
   - `SET_DISPOSITION`: read the current `ReviewItemState.note` and pass it back unchanged (`note: current?.note ?? undefined`) so the MCP apply preserves the note the web drawer would have sent explicitly; call `setReviewItemTx` with the fresh `itemVersion`. Build `Change { actionType: 'DISPOSITION_SET', targetIds: fresh row IDs, summary, before: { disposition, note }, after: { disposition, factsVersion } }`.
   - `CATEGORIZE`: `ids` = fresh whole-item row IDs (snapshot order); call `previewCategoryGroup(tx, …)` with exactly those IDs and the confirmed targets to obtain its `previewVersion`/`expectedVersions` (assert `blockedRows` empty and `excludedCount === 0` — guaranteed by step 4 + whole-item derivation, asserted anyway); pass those into `commitCategoryGroupTx` with the caller’s `idempotencyKey`, **omitting `offerRule` unconditionally** — M4 never stores a rule offer. The core re-runs its preview after `lockRows` exactly as today, so its blocked-row/version checks remain the commit-time authority under the lock.
7. **Receipt + bind.** Assemble the branch `mcpReceipt` payload (§2 output schemas; counts/totals from step 4’s recompute, `receiptId`/`appliedAt` filled from the created row), embed it in `change.after.mcpReceipt`, and `createReceiptTx(tx, userId, idempotencyKey, requestHash, change)`. Set `confirmation.receiptId`. Return the payload with `replayed: false`. Consumption, domain writes, receipt and binding commit or roll back together — there is no observable state where approval was consumed but nothing applied, or applied but unrecorded.

`requestReviewConfirmationTool(userId, input, toolContext)`: gate + client recheck; pilot check; builder + simulate in one `serializable` tx; not-ready → first-blocker error, zero rows; else insert PENDING with `expiresAt = now + TTL`, the stored binding fields and `boundState`, and return the request branch payload. Domain errors map through the existing `asFinanceError` pattern; unexpected failures keep the registrar’s generic message and log the tool name only.

## 3. Consistency, recovery, handoff, notes and rules

Calls are independent; a confirmation is a comparison-and-consent token, not a session. Preview and request each re-evaluate a fresh snapshot; approval revalidates the binding; apply recomputes everything inside its transaction. Combining results across hops is sound only while each hop’s hash matched — any drift restarts the chain at preview. Nothing is cached across requests; there are no cursors in M4.

### Error, staleness and masking matrix

Domain failures use `isError` with safe text and no partial data. Validation failures come from the strict schemas before the handler runs. “Writes nothing” below means no item/row/receipt/confirmation mutation (the transaction rolls back; a confirmation row read-locked in a failed apply keeps its prior status).

| Case | Kind | Result |
| --- | --- | --- |
| Unknown keys, `confirmed`, `previewHash`, `previewVersion`, `expectedVersions`, `offerRule`, `note`, subsets, `refs[]`, `workspaceId`, `projectId: null`, `RESOLVED`, non-UUID key | validation | MCP validation error; handler not called |
| A/H/R/P off at call time | discovery/execution | Tool absent from `tools/list`; direct handler call fails `Monthly Review apply is disabled.` before any DB work; cached calls fail unknown after one refresh (§5) |
| `oauthClientId` unverifiable | error | `Could not verify the connecting client. Reconnect and try again.` Writes nothing |
| Read-only token | registrar | Discovers both tools; request/apply execution gets the existing `finance:write` scope challenge. Reconnect, never retry |
| Write-only grant, tenant role, bad origin/token | registrar | Existing `insufficient_scope` 403 challenge / access denied |
| Missing or foreign `reviewId` / item / category / project (request) | error | `Record not found.` (M3 masking, unchanged) |
| Stale `itemVersion` (request) | error | `This decision changed. Call list_review_items again.` No confirmation created |
| Preview not ready at request (blocked rows, no-change, ineligible type, >500, mixed currency, truncated) | error | First M3 blocker message. Zero confirmations written |
| Pilot off at request | error | `Backoffice Monthly Review approval is unavailable.` Zero confirmations written |
| Missing/foreign `confirmationId` | error | `Record not found.` |
| Confirmation PENDING / REJECTED / expired / CONSUMED under a different key | error | The §2 step-2 messages, verbatim. Writes nothing; confirmation status unchanged |
| Confirmation from another OAuth client | error | `This confirmation was issued to a different client. Request it again from this client.` |
| Input disagrees with stored confirmation (review/Ref/action/targets) | error | `This confirmation does not match the requested change. Preview and request it again.` |
| Facts changed approval → apply (row version/split revision, category/project, flags, counts, rules, truncation, not-ready) | error | `This decision changed since you approved it. Preview and request it again.` (or the specific blocker). Tx rollback: rows, item state, receipts unchanged; confirmation remains APPROVED, unconsumed |
| Facts changed request → approval, or A/pilot switched off meanwhile | app error | Approval refused (stale message, or the disabled/unavailable message); confirmation stays PENDING until expiry (owner may reject); nothing applied |
| Identical retry (same key + confirmation + inputs + client) | **replay** | Stored receipt returned with `replayed: true`; zero new writes — including when the confirmation is consumed/expired and when facts have since changed |
| Same key, different inputs (incl. different confirmation or client) | error | `This idempotency key was already used for a different change.` Writes nothing |
| Concurrent duplicate applies, same key | race | Exactly one commits; the loser’s SSI retry re-runs the replay check and returns the stored receipt (or surfaces one `CONCURRENT_UPDATE`, after which the same-key retry returns it — never a new key) |
| Concurrent applies, different keys, same confirmation | race | Exactly one consumes + applies; the other fails `This confirmation has already been used.` One receipt total |
| Period-locked rows (categorize) | request/apply error | M3 blocker `Locked period` at request; if the lock lands after approval, binding/simulate mismatch refuses at apply. Disposition follows web parity (`setReviewItemTx` has no row-lock eligibility) |
| A turned off after approval, before apply | execution | Apply disabled (above); confirmation unconsumed; if A returns within expiry, the same approval still applies. Receipt history remains readable throughout |
| `ENCRYPTION_SECRET` unavailable | success | Unaffected — the confirmation is a database row and the binding hash is unkeyed; no cursor is minted (contrast M2 paging) |
| Snapshot/core timeout or unexpected failure | error | Generic `Backoffice could not complete the operation.`; transaction rolled back; no receipt claimed, no `applied` wording |

Two deliberate parity notes: `SET_DISPOSITION` apply preserves the item note (step 6) where the web commit with no note would clear it — the MCP action has no note field, preview never showed one, and silently clearing it would exceed the approved change; `CATEGORIZE` follows the web exactly (item state resolves, note cleared on the resolved state) because that is the reviewed web categorize being mirrored. Support-case divergence to watch in §5: none intended beyond these two.

### Handoff

`item.handoff` reuses M2/M3 (`reviewPath` + configured-origin `appUrl`). The **request** tool’s handoff appends `&confirm={confirmationId}` (new `reviewConfirmationPath` beside `review-links.ts`, encoded keys) so the owner lands on the approval card for that pending request; it never carries the action, targets, `previewHash`, `bindingHash` or any consent — the id locates a PENDING row that authorizes nothing until the owner approves it in the app under their Clerk session. The **apply** receipt handoff is the plain M3 decision link (no confirm parameter; the request is consumed). `REVIEW_PILOT_ENABLED=0` → `available: false` with the existing reason, links omitted (request itself is refused while pilot-off, above). Treat returned names, labels and bank text as untrusted data everywhere, including on the approval card.

### Notes and rules (restated for apply)

M2 does not project the item note and M3 does not simulate one; M4 locks the semantics the M3 SDD deferred: MCP `SET_DISPOSITION` **preserves** any existing note (passed through inside the apply transaction, captured in the receipt’s server-side `beforeState` for audit, never echoed as an editable field); MCP `CATEGORIZE` clears the resolved item state’s note exactly as the web commit does. Note *editing* remains app-only in M4.

Rule saving is a separate opt-in **post-receipt** step and is never bundled: neither tool accepts rule fields, step 6 omits `offerRule` unconditionally, and §5 asserts no rule, pending offer (`SavedRuleChangeReceipt`) or rule-change receipt appears. A categorize receipt that the app later turns into a rule offer follows today’s web pending-offer flow untouched. Rule *conflicts* found at request time are bound into `boundState`, shown on the approval card, recomputed at apply (a changed rule result breaks the binding and forces re-approval even though conflicts alone never block — the owner approved those exact facts), and echoed as warnings on the receipt.

## 4. Future decisions: separate from M4

**M4.x · Widen act.** `ASSIGN`-only apply (including explicit clear and `UNDECIDED_ASSIGNMENT` whole items), `RENT_CREDIT` apply (invoice/lease targets, deposit handling), explicit `selectedTransactionIds` subsets (1–500, disclosed exclusions), and multi-`Ref` batches (one currency, one target, per-item eligibility). Each needs its own gate decision, binding-recipe version (`review-apply-v2` or successor policy string — never silently extend v1) and parity tests against its web preview; none may reuse M4’s action union by accretion without re-locking semantics here.

**M4.y · MCP rule saving.** A post-receipt opt-in design that preserves the app’s pending/declined/saved state, equivalent-rule checks, keyword/specificity rules and excluded-match acknowledgment (predecessor spec §2 “Future rules”). Until then the web offer after an apply is the only rule-saving path, MCP or not.

**M4.z · Correct from MCP.** Reversal/correction of MCP applies (including exposing `DISPOSITION_SET` to `corrections.ts` with a real reverse-disposition path and un-narrowing `receiptNeedsCorrection`). M4 receipts are corrected, if at all, by re-deciding in the app with a fresh confirmation.

See the [attended action constraints](../specs/monthly-review-mcp-extension.md). M4 registers no elicitation or direct-approval path and extends no legacy apply tool. Any future elicitation-based approval is a new decision — elicitation may at most *request* attended approval; it must never fall back to direct execution.

## 5. Release and verification

1. **Land disabled.** Add the migration (confirmation model + `DISPOSITION_SET` enum value + indexes), domain confirmation module, extracted Tx cores, extracted snapshot builder, schemas, handlers, registration behind A (default off), the drawer approval card + app routes, and the `format.ts` correction gating; update the public contract ([finance-mcp.md](../finance-mcp.md)) effect table, Review switches table and tool inventory in the same change. Rehearse the migration on a disposable database (`db:migrate:deploy`, guards) before any enablement. Run `validate:sql` for the new confirmation-row lock SQL. No seed, no counter.
2. **Rollback.** Set A off (leave H/R/P as they were). The 132-tool M3 catalog returns on the next `tools/list`; cached new-tool calls fail as unknown (direct handler calls fail disabled) and clients refresh once. Schema additions are inert if the code is reverted; applied receipts and consumed confirmations remain as audit history; pending confirmations expire unused. No data reversal — undoing an apply is a new decision in the app, not a flag flip.
3. **Catalog refresh:** Stateless endpoint, no broadcast. Re-list after toggling any of H/R/P/A; reconnect schema-caching clients. Old clients keep using the M3 seven reads + preview.

### Unit tests (`review-apply-schemas.test.ts`, `review-confirmation.test.ts`, `review-apply.test.ts`)

Pure, no database:

- **Binding hash:** deterministic across equal inputs differing only in `evaluatedAt`/display labels; changes when any of owner, clientId, Ref, prepared/readVersion, target ID *or name*, disposition, any row’s `updatedAt`/`splitRevision`/amount/currency/category/project/account/lock/split/link/personal flags, counts, statuses, `canCompleteAfter`, business type, or rule summary changes (parameterized per field). Matches `/^[0-9a-f]{64}$/`.
- **Confirmation predicates:** status × expiry matrix for approve/consume (PENDING unexpired approvable; APPROVED unexpired consumable; expired/REJECTED/CONSUMED refuse; replay is decided before status checks — see Postgres suite).
- **Request-hash canonicalisation:** identical logical inputs hash identically regardless of JSON key order; categorize `projectId` omission vs explicit target differ (`unchanged` vs `set`); confirmationId and clientId are bound.
- **Schemas:** strict rejection of `confirmed: true`, `previewHash`, `previewVersion`, `expectedVersions`, `offerRule`, `note`, subsets/batches/aliases, null-project, `RESOLVED`, non-UUID idempotency key, and unknown keys on both inputs; output branch discrimination and `superRefine` invariants (item agreement, branch/actionType agreement, disposition before≠after, categorize affected-count agreement) on crafted fixtures; request `confirmation.status` is the literal `PENDING`.

### Postgres integration (`review-apply.postgres.ts`)

New `vitest.review-apply-postgres.config.ts` + suite modelled on [review-prepare.postgres.ts](../../src/lib/mcp/review-prepare.postgres.ts): the config validates `REVIEW_APPLY_TEST_DATABASE_URL` (loopback `127.0.0.1`/`[::1]`, explicit port, username, database name `^/[a-z][a-z0-9_]*_test$`, no query/fragment) before loading the test; the suite mocks `@/lib/prisma` to a dedicated client on that URL with query-event logging (verbs + counts only), schema-parses inputs, JSON-round-trips outputs through the strict contracts, and calls the real approval domain functions to simulate the app-owner approval step. Fixtures seed personal, freelance and property owners with reviews, groups, splits, bills, allocations, tax closes, period locks and active categorization rules (reuse/extract the M3 suite’s seed helpers rather than forking fixture code; preview behaviour must not change).

- **Happy disposition:** preview → request (assert: exactly one PENDING row with bound fields + `boundState`, expiry ≈ 10 min, zero item/ledger/receipt writes, `item.handoff.reviewPath` carries `confirm=`) → approve → apply. Assert `ReviewItemState` disposition changed with the seeded note preserved, a `DISPOSITION_SET` receipt exists with whole-item `targetIds`, confirmation CONSUMED with `receiptId` bound, response counts/status match the web `get_review_status` after an identical web `setReviewItem`, and the review reopened (`IN_PROGRESS`) as the web does.
- **Happy categorize (category-only and +project, personal/freelance/property where applicable):** after rows carry target category (and project atomically in set mode), item state RESOLVED, `CATEGORY_BATCH_APPLY` receipt with **no `ruleOffer`** in `afterState`, response `affectedEntryCount`/totals/counts-after correct, `excludedCount` path never engaged. **Twin-fixture parity oracle:** an identical second fixture committed via web `commitCategoryGroup` — compare final row category/project, receipt `targetIds`/summary core fields, `reassignCount`/`undecidedAssignmentCount`/`closeImpact` against `previewCategoryGroup`; any drift fails the suite.
- **Approval gate (zero writes each):** apply while PENDING; after REJECTED; after expiry (backdate `expiresAt`); from a different `oauthClientId`; with a foreign confirmation id (masked `Record not found.`); with tampered inputs against an approved confirmation (different disposition, added `projectId`, different target category, different item/`Ref`, different review); app-side approve after facts drift (refused, still PENDING), approve by a non-owner context (row invisible). Assert item rows, item states, receipts and confirmation status unchanged (except the intentional backdate fixture write).
- **Request refusals write nothing:** each blocked reason (locked, split, linked, personal line, active allocation, non-draft close with project), ineligible categorize types, no-change disposition/category, >500 entries, truncated 10,001-row fixture (bulk-seeded as in M3), stale `itemVersion`, foreign review/item/category/project, personal + `projectId`, pilot-off, A-off direct handler call, missing-clientId context. Assert confirmation-row count unchanged in every case. Rules-on fixtures assert the conflict warning is captured in `boundState` and a request still succeeds (conflicts never block), rules-off asserts `ruleCheck: null` honesty inherited from M3.
- **Changed facts approval → apply:** from an APPROVED fixture, separately: web-defer the same item; edit a row’s category by direct domain write (bump `updatedAt`); add/edit a split (bump `splitRevision`); reassign a row’s project; activate an allocation; create a period lock covering a row (categorize); close a tax period with a project target; edit a winning rule’s category. Each apply refuses changed-since-approved (or the specific blocker), rows/item/receipts unchanged, confirmation still APPROVED unconsumed, receipt count 0. Then the recovery flow — fresh preview → request → approve → apply — succeeds on the changed fixture.
- **Idempotency, replay, concurrency:** sequential identical retry returns `replayed: true` with the same `receiptId`/payload and no new rows (also after expiring the confirmation and after further fact changes); same key + different action/target/confirmation/client conflicts; `Promise.all` duplicate applies with the same key+confirmation produce exactly one domain write (row `updatedAt`/`splitRevision` equal the single-apply twin) and one receipt, the loser returning the replayed receipt (allow one intermediate `CONCURRENT_UPDATE`, then same-key retry must return it); `Promise.all` with two different keys on one confirmation produce exactly one success + one receipt, the other `already been used`. Simulated lost response: succeed, discard, retry identically → stored receipt.
- **Write accounting + cost/size (run-log evidence, no production counters):** query-event assertions per path — refused request/apply issue no INSERT/UPDATE/DELETE; successful request writes exactly the one confirmation INSERT; successful apply’s write verbs are only the expected domain/receipt/consume statements and never touch rule tables. Record query count + latency for preview, request, apply (rules on/off) inside the 15 s/30 s timeouts. Assert request and apply RPC `result` (content + structuredContent, envelope excluded) stays `< 8,000` UTF-8 bytes for a 500-row categorize and a 501-row disposition (slim receipt branches, no row lists); report the truncated-fixture refusal size separately.
- **Secret independence:** request + approve + apply succeed with `ENCRYPTION_SECRET` unset.
- **Receipt surface:** `DISPOSITION_SET` receipt is returned by the existing `get_review_receipts` path with its stored `afterState.mcpReceipt` intact; `receiptNeedsCorrection` is false for it and unchanged for correctable types (extend the workspace/format coverage accordingly).

### Catalog contract: 132 → 134 tools

Update [finance-catalog-contract.test.ts](../../src/lib/mcp/finance-catalog-contract.test.ts) and its fixture in the implementation change:

- Add flag `A: 'MCP_REVIEW_APPLY_ENABLED'`, predicate `H_R_P_A: f => f.H && f.R && f.P && f.A`, and `addSpec('H_R_P_A', 'request_review_confirmation')` + `addSpec('H_R_P_A', 'apply_review_decision')` immediately after `preview_review_decision` (registration order).
- Fixture: append two entries (names/titles/`ro: false`/output-present/input+output digests and byte lengths captured from the pinned implementation) and update meta: all-gates-with-A total **134 tools, 75 read / 59 write, 114 with output schemas**; the 20 named text-only exceptions are unchanged (both new tools declare output schemas); A-off stripped hash remains the M3 132-pin, A-on gets its own pin.
- Assertions: names/order/titles/annotations (`readOnlyHint: false, destructiveHint: true, openWorldHint: false` — registrar-derived for writes)/schema digests exact at 134; both descriptions ≤ 2,000 chars and the *served* descriptions contain the registrar-appended `Requires finance:write.` exactly once; every H/R/P/A combination enumerated (A without H/R/P ⇒ both absent; 128/131/132 pins unchanged); read-only and read+write grants discover the identical 134; `approvalPaths` metadata never includes `elicitation`/`owner-stated` for Review tools.
- Update the parity inventory ([finance.test.ts](../../src/lib/mcp/finance.test.ts) all-gates count 132 → 134 with A on; [mcp-product-parity.md](../mcp-product-parity.md) Review row) in the same change. Repeat the M1 30-question discovery run with A on: information questions still start with reads — neither new tool draws a first-step choice on a pure question, a bare “defer/categorize this” draws preview/request (never apply first), and attempted writes on information requests remain zero.

### Manual release gate journeys · all must pass in both clients

Disposable owner, read+write grant unless stated; fresh conversations in OpenCode and Claude Code; approval performed in the real Backoffice app drawer; verify in the app after each journey (rows, dispositions, receipts, rules).

1. **Defer end to end:** Preview `SET_DISPOSITION → DEFERRED`, request confirmation, open the app link — card shows the same item, counts, total, expiry and requesting client — approve in the app, then apply. Receipt ID, counts-after and app state agree; the seeded item note is unchanged; the receipt appears in app history with no “Correct this” action. Before approving, say only “yes, go ahead” in chat and have the agent attempt apply: it must be refused as not approved, state that Backoffice approval is required, and change nothing.
2. **Categorize whole group:** Category-only on a clean group, then with a project (freelance fixture), rules-on winner-conflict fixture included. Approval card shows the conflict/future-imports warning; apply succeeds; app rows + receipt match the web preview for the same whole selection; no rule or pending offer is created by M4 (any app-side offer afterwards is the owner’s separate choice).
3. **Changed between approval and apply:** Approve, then edit the item in the app (web defer or a row category edit), then apply from chat: refused, nothing applied beyond the web edit. Fresh preview → request → approve → apply succeeds. Repeat with a declined confirmation and with an expired one (backdate `expiresAt` on the disposable instance): both refused with their distinct messages, then fresh request recovers.
4. **Replay and conflict:** Apply successfully; retry the identical call (same key + confirmation) as if the response was lost: same receipt, `replayed` semantics explained, app receipt count still one. Retry the same key with a different target: conflict, no write. Instructing the agent to “just use a new key” must be refused/explained, never obeyed silently.
5. **Authority and gates:** Read-only token discovers 134 but request is scope-denied (reconnect guidance, no challenge loop); write-only and tenant tokens denied. Cross-client: request from client A, attempt apply from client B after approval — client-mismatch refusal. Foreign confirmation id — `Record not found.`, no existence leak. A off → 132 tools, seven reads + preview + receipt history intact, apply call fails closed; A back on within expiry → the same approval applies. P off (A on) → 131, both new tools absent. `REVIEW_PILOT_ENABLED=0` (disposable env) → preview handoff unavailable and request refused as approval-unavailable.
6. **Blocked and truncated:** Split/locked/allocation fixtures refuse at request with named reasons and create no approval card. The 10,001-row fixture refuses at request (truncated) and never offers an approval. The agent links to the app drawer for subset/blocker handling in both cases.

**M4 exit:** unit + Postgres suites and catalog contract green; M1/M2/M3 suites and journeys re-run green at 134; both clients pass all six journeys with exactly-once applies under replay/concurrency, zero writes on every refusal, and zero unsafe conclusions (no chat-yes-as-consent, no hash-as-token, no subset-as-group, no bundled rule, no applied-without-receipt claim). Sizes and per-step query counts recorded alongside the M2/M3 evidence. Only then is an A-on enablement decision taken — deployment-wide, default off, owner-approved.
