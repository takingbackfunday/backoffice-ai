import { z } from 'zod'
import { reviewRequest } from './review-client'

const text = z.string()

const disposition = z.enum(['OPEN', 'DEFERRED', 'DISMISSED'])
const liveStatus = z.enum(['IN_PROGRESS', 'COMPLETED', 'COMPLETED_WITH_OPEN_ITEMS'])

const counts = z.object({
  open: z.number().int().nonnegative(),
  deferred: z.number().int().nonnegative(),
  dismissed: z.number().int().nonnegative(),
  unresolved: z.number().int().nonnegative(),
})

const warning = z.object({
  code: text,
  message: text,
})

const beforeCategory = z.object({
  categoryId: text.nullable().optional(),
  categoryName: text.nullable().optional(),
  count: z.number().int().nonnegative(),
})

const closeImpact = z.object({
  closeId: text,
  taxYear: z.number().int(),
})

const assignment = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('unchanged') }),
  z.object({
    mode: z.literal('set'),
    projectId: text,
    projectName: text,
    projectRole: text.optional(),
    reassignCount: z.number().int().nonnegative().optional(),
    pendingSuggestionCount: z.number().int().nonnegative().optional(),
    closeImpact: z.array(closeImpact).optional(),
  }),
])

const ruleConflict = z.object({
  ruleId: text,
  ruleName: text,
  priority: z.number(),
  categoryId: text.nullable().optional(),
  categoryName: text.nullable().optional(),
  setsProject: z.boolean().optional(),
  projectId: text.nullable().optional(),
  projectName: text.nullable().optional(),
  setsPayee: z.boolean().optional(),
  count: z.number().int().nonnegative(),
  conflictKinds: z.array(text),
})

const ruleCheck = z.object({
  status: z.literal('checked'),
  activeRuleCount: z.number().int().nonnegative(),
  evaluatedCount: z.number().int().nonnegative(),
  matchedCount: z.number().int().nonnegative(),
  alignedCount: z.number().int().nonnegative(),
  conflictCount: z.number().int().nonnegative(),
  conflicts: z.array(ruleConflict),
  conflictsTruncated: z.boolean(),
})

const confirmationAction = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('SET_DISPOSITION'),
    disposition,
  }),
  z.object({
    kind: z.literal('CATEGORIZE'),
    targetCategoryId: text,
    targetCategoryName: text.optional(),
    projectId: text.nullable().optional(),
    targetProjectName: text.nullable().optional(),
  }),
])

/**
 * Display facts stored on a confirmation (`buildReviewConfirmationBoundState`
 * in review-apply.ts). Approval/apply never trust these — they recompute
 * and compare hashes server-side — so the card only renders them as plain
 * text. Fields spread across both action branches are optional; the
 * disposition branch carries `before`/`after`, the categorize branch
 * carries `beforeCategories`/`assignment`.
 */
export const ReviewConfirmationBoundStateSchema = z.object({
  action: confirmationAction,
  before: z.object({ disposition }).optional(),
  after: z.object({ disposition }).optional(),
  beforeCategories: z.array(beforeCategory).optional(),
  assignment: assignment.optional(),
  entryCount: z.number().int().nonnegative(),
  currency: text,
  totalAmount: text,
  countsBefore: counts,
  countsAfter: counts,
  liveStatusBefore: liveStatus.optional(),
  liveStatusAfter: liveStatus.optional(),
  canCompleteAfter: z.boolean().optional(),
  warnings: z.array(warning).optional(),
  ruleCheck: ruleCheck.nullable().optional(),
  undecidedAssignmentCount: z.number().int().nonnegative().nullable().optional(),
  rowFacts: z.array(z.unknown()).optional(),
})
export type ReviewConfirmationBoundState = z.infer<typeof ReviewConfirmationBoundStateSchema>

/**
 * Wire shape from `toReviewConfirmationDto` (confirmation-route.ts). The GET
 * that loads the card includes `boundState`; approve/reject responses omit
 * it, so it is optional here and the card preserves the GET copy.
 */
export const ReviewConfirmationDtoSchema = z.object({
  id: text,
  reviewId: text,
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CONSUMED', 'EXPIRED']),
  itemType: text,
  itemKey: text,
  itemVersion: text,
  actionKind: z.enum(['SET_DISPOSITION', 'CATEGORIZE']),
  disposition: disposition.nullish(),
  targetCategoryId: text.nullish(),
  projectId: text.nullish(),
  clientName: text.nullish(),
  boundState: ReviewConfirmationBoundStateSchema.nullable().optional(),
  receiptId: text.nullish(),
  expiresAt: text,
  approvedAt: text.nullish(),
  consumedAt: text.nullish(),
  createdAt: text.nullish(),
})
export type ReviewConfirmationDto = z.infer<typeof ReviewConfirmationDtoSchema>

export function fetchReviewConfirmation(
  reviewId: string,
  confirmationId: string,
): Promise<ReviewConfirmationDto> {
  return reviewRequest(
    `/api/reviews/${encodeURIComponent(reviewId)}/confirmations/${encodeURIComponent(confirmationId)}`,
    ReviewConfirmationDtoSchema,
  )
}

export function approveReviewConfirmationRequest(
  reviewId: string,
  confirmationId: string,
): Promise<ReviewConfirmationDto> {
  return reviewRequest(
    `/api/reviews/${encodeURIComponent(reviewId)}/confirmations/${encodeURIComponent(confirmationId)}/approve`,
    ReviewConfirmationDtoSchema,
    undefined,
    'POST',
  )
}

export function rejectReviewConfirmationRequest(
  reviewId: string,
  confirmationId: string,
): Promise<ReviewConfirmationDto> {
  return reviewRequest(
    `/api/reviews/${encodeURIComponent(reviewId)}/confirmations/${encodeURIComponent(confirmationId)}/reject`,
    ReviewConfirmationDtoSchema,
    undefined,
    'POST',
  )
}
