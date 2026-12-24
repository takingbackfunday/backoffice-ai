/**
 * Monthly Review act contract (SDD: sdd-m4-review-act).
 *
 * Pure Zod v4 schemas for `request_review_confirmation` and
 * `apply_review_decision`: the M3 flat decision reference plus, for apply,
 * a confirmation id and one idempotency key. Every object is strict, so the
 * commit-only and caller-supplied-hash fields listed in the SDD input
 * section are rejected by construction on both tools, at the top level and
 * inside `action`.
 *
 * Request outputs are the corresponding M3 preview branch payloads verbatim
 * plus a literal-PENDING `confirmation` block. Apply outputs are slim
 * receipt branches: the pre-apply View and item projection, whole-item
 * affected counts/totals, before/after decision counts and live statuses,
 * and the shared `receipt` tail. Shared shapes are reused, not forked: the
 * View/Decision/counts come from `./review-read-schemas`, the action union
 * and the preview branch shapes (including the categorize action echo,
 * before-categories, assignment and warning shapes, taken from the preview
 * schemas' `.shape`) come from `./review-prepare-schemas`.
 */
import { z } from 'zod/v4'
import { decision, decisionCounts, viewShape } from './review-read-schemas'
import {
  previewReviewCategorizeOutputSchema,
  previewReviewDispositionOutputSchema,
  reviewDecisionActionSchema,
} from './review-prepare-schemas'

// ── Inputs ──────────────────────────────────────────────────────────────────
const idInput = z.string().trim().min(1).max(200)

// Mirrors the M3 `itemType` enum in `./review-prepare-schemas` (that module
// does not export it); keep the five values identical to the M2/M3 reads.
const itemType = z.enum([
  'OVERLAP_AMBIGUOUS', 'RENT_CREDIT_EXCEPTION', 'CATEGORY_GROUP', 'OUTLIER_TX', 'UNDECIDED_ASSIGNMENT',
])

export const requestReviewConfirmationSchema = z.strictObject({
  reviewId: idInput,
  itemType,
  itemKey: idInput,
  itemVersion: idInput,
  action: reviewDecisionActionSchema,
})

export const applyReviewDecisionSchema = z.strictObject({
  reviewId: idInput,
  itemType,
  itemKey: idInput,
  itemVersion: idInput,
  action: reviewDecisionActionSchema,
  confirmationId: idInput,
  idempotencyKey: z.uuid(),
})

// ── Shared output pieces ────────────────────────────────────────────────────
const idOutput = z.string().min(1).max(200)
const isoTimestamp = z.iso.datetime()
const nonnegativeInt = z.number().int().nonnegative()
const reviewStatus = z.enum(['IN_PROGRESS', 'COMPLETED', 'COMPLETED_WITH_OPEN_ITEMS'])

// Request branch tail: a request is never approval, so the status is the
// literal PENDING and `ready` below is the literal true (a not-ready
// request is an error, never a structured payload).
const confirmationBlock = z.strictObject({
  confirmationId: idOutput,
  status: z.literal('PENDING'),
  expiresAt: isoTimestamp,
})

// Apply branch tail, shared by both branches.
const receiptBlock = z.strictObject({
  receiptId: idOutput,
  confirmationId: idOutput,
  idempotencyKey: z.uuid(),
  actionType: z.enum(['DISPOSITION_SET', 'CATEGORY_BATCH_APPLY']),
  summary: z.string(),
  appliedAt: isoTimestamp,
  replayed: z.boolean(),
})

// Fields common to both apply branches: whole-item affected count and the
// pre-apply recompute's currency/total, decision counts, live statuses and
// completion flags. Timestamp/count shapes are reused from the M3 preview
// simulation tail rather than re-declared.
const applyCommonShape = {
  affectedEntryCount: nonnegativeInt,
  currency: previewReviewCategorizeOutputSchema.shape.currency,
  totalAmount: previewReviewCategorizeOutputSchema.shape.totalAmount,
  decisionCountsBefore: decisionCounts,
  decisionCountsAfter: decisionCounts,
  liveStatusBefore: reviewStatus,
  liveStatusAfter: reviewStatus,
  canCompleteBefore: z.boolean(),
  canCompleteAfter: z.boolean(),
  receipt: receiptBlock,
}

// ── Request outputs ─────────────────────────────────────────────────────────
// Branch shapes are the M3 preview shapes verbatim (spread from `.shape` so
// they cannot drift), with `ready` narrowed to the literal `true` and the
// `confirmation` block added. Zod v4 `extend` would drop the preview
// `superRefine`, so the categorize invariants are re-applied explicitly.
export const requestReviewConfirmationDispositionOutputSchema = z.strictObject({
  ...previewReviewDispositionOutputSchema.shape,
  ready: z.literal(true),
  confirmation: confirmationBlock,
}).superRefine((output, ctx) => {
  if (output.before.disposition === output.after.disposition) {
    ctx.addIssue({ code: 'custom', message: 'Disposition must change.' })
  }
})

export const requestReviewConfirmationCategorizeOutputSchema = z.strictObject({
  ...previewReviewCategorizeOutputSchema.shape,
  ready: z.literal(true),
  confirmation: confirmationBlock,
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

export const requestReviewConfirmationOutputSchema = z.union([
  requestReviewConfirmationDispositionOutputSchema,
  requestReviewConfirmationCategorizeOutputSchema,
])

// Aliases following the shorter preview-branch naming pattern
// (`previewReviewDispositionOutputSchema` in M3).
export const requestReviewDispositionOutputSchema = requestReviewConfirmationDispositionOutputSchema
export const requestReviewCategorizeOutputSchema = requestReviewConfirmationCategorizeOutputSchema

// ── Apply outputs ───────────────────────────────────────────────────────────
// Branch 1 — SET_DISPOSITION
export const applyReviewDispositionOutputSchema = z.strictObject({
  ...viewShape,
  action: previewReviewDispositionOutputSchema.shape.action,
  item: decision,
  before: previewReviewDispositionOutputSchema.shape.before,
  after: previewReviewDispositionOutputSchema.shape.after,
  ...applyCommonShape,
}).superRefine((output, ctx) => {
  if (output.before.disposition === output.after.disposition) {
    ctx.addIssue({ code: 'custom', message: 'Disposition must change.' })
  }
  if (output.affectedEntryCount !== output.item.entryCount ||
      output.currency !== output.item.currency ||
      output.totalAmount !== output.item.totalAmount) {
    ctx.addIssue({ code: 'custom', message: 'Apply fields must match item.' })
  }
  if (output.receipt.actionType !== 'DISPOSITION_SET') {
    ctx.addIssue({ code: 'custom', message: 'Receipt actionType must match the disposition branch.' })
  }
})

// Branch 2 — CATEGORIZE
export const applyReviewCategorizeOutputSchema = z.strictObject({
  ...viewShape,
  action: previewReviewCategorizeOutputSchema.shape.action,
  item: decision,
  entryCount: nonnegativeInt,
  ...applyCommonShape,
  beforeCategories: previewReviewCategorizeOutputSchema.shape.beforeCategories,
  assignment: previewReviewCategorizeOutputSchema.shape.assignment,
  undecidedAssignmentCount: previewReviewCategorizeOutputSchema.shape.undecidedAssignmentCount,
  warnings: previewReviewCategorizeOutputSchema.shape.warnings,
}).superRefine((output, ctx) => {
  // The whole item is affected: categorize updates every entry in it.
  if (output.affectedEntryCount !== output.entryCount ||
      output.entryCount !== output.item.entryCount ||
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
  if (output.receipt.actionType !== 'CATEGORY_BATCH_APPLY') {
    ctx.addIssue({ code: 'custom', message: 'Receipt actionType must match the categorize branch.' })
  }
})

export const applyReviewDecisionOutputSchema = z.union([
  applyReviewDispositionOutputSchema,
  applyReviewCategorizeOutputSchema,
])

// Aliases following the union naming pattern (`applyReviewDecision*`).
export const applyReviewDecisionDispositionOutputSchema = applyReviewDispositionOutputSchema
export const applyReviewDecisionCategorizeOutputSchema = applyReviewCategorizeOutputSchema
