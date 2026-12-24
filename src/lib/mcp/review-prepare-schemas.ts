/**
 * Monthly Review prepare contract (SDD: sdd-m3-review-prepare).
 *
 * Pure Zod v4 schemas for `preview_review_decision`: one flat decision
 * reference plus a single nested `action`, and one strict output object per
 * action branch. The shared View, handoff, counts and decision shapes are
 * imported from `./review-read-schemas` so the M3 payload cannot drift from
 * the M2 reads. Amounts are signed fixed-two-decimal strings per currency.
 */
import { z } from 'zod/v4'
import { decision, decisionCounts, viewShape } from './review-read-schemas'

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

// ── Shared output pieces ────────────────────────────────────────────────────
const idOutput = z.string().min(1).max(200)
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
