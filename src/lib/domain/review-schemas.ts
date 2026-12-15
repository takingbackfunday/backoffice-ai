import { z } from 'zod'

const id = z.string().min(1).max(200)
const key = z.string().uuid()
const ids = z.array(id).min(1).refine(a => new Set(a).size === a.length, 'Duplicate selection.')
export const IsoDateSchema = z.string().date()
export const CreateReviewBodySchema = z.object({
  periodStart: IsoDateSchema, periodEnd: IsoDateSchema, periodLabel: z.string().trim().min(1).max(60), accountIds: ids,
}).strict()
export const PatchReviewBodySchema = CreateReviewBodySchema.partial().extend({
  status: z.enum(['IN_PROGRESS', 'COMPLETED', 'COMPLETED_WITH_OPEN_ITEMS']).optional(),
})
export const LinkImportBodySchema = z.object({ importBatchId: id }).strict()
export const PatchReviewItemBodySchema = z.object({
  itemKey: id, itemType: z.enum(['CATEGORY_GROUP', 'RENT_CREDIT_EXCEPTION', 'OUTLIER_TX', 'OVERLAP_AMBIGUOUS']),
  disposition: z.enum(['OPEN', 'DEFERRED', 'DISMISSED']),
  note: z.string().trim().max(500).nullable().optional(),
}).strict()
export const RowVersionSchema = z.object({ updatedAt: z.string().datetime(), splitRevision: z.number().int().min(0) })
export const AssignmentCommitBodySchema = z.object({
  reviewId: id.optional(), projectId: id.nullable(), previewVersion: id, idempotencyKey: key,
}).strict()
export const CategoryBatchPreviewBodySchema = z.object({
  transactionIds: ids.refine(a => a.length <= 500), targetCategoryId: id,
}).strict()
export const CategoryBatchCommitBodySchema = CategoryBatchPreviewBodySchema.extend({
  expectedVersions: z.record(RowVersionSchema), previewVersion: id, idempotencyKey: key,
})
const rent = z.object({ purpose: z.literal('RENT'), transactionId: id, invoiceId: id }).strict()
const deposit = z.object({ purpose: z.literal('REFUNDABLE_DEPOSIT'), transactionId: id, leaseId: id }).strict()
export const RentDecisionPreviewBodySchema = z.discriminatedUnion('purpose', [rent, deposit])
const confirmation = { expectedVersion: RowVersionSchema, previewVersion: id, idempotencyKey: key, itemKey: id.optional() }
export const RentDecisionCommitBodySchema = z.discriminatedUnion('purpose', [
  rent.extend(confirmation), deposit.extend({ ...confirmation, confirmedRefundable: z.literal(true) }),
])
export const ReverseReceiptBodySchema = z.object({ reason: z.string().trim().min(1).max(300), idempotencyKey: key, previewVersion: id }).strict()
export type ScopeInput = z.infer<typeof CreateReviewBodySchema>
export type AssignmentInput = z.infer<typeof AssignmentCommitBodySchema>
export type CategoryInput = z.infer<typeof CategoryBatchPreviewBodySchema>
export type CategoryCommit = z.infer<typeof CategoryBatchCommitBodySchema>
export type RentInput = z.infer<typeof RentDecisionPreviewBodySchema>
export type RentCommit = z.infer<typeof RentDecisionCommitBodySchema>
export type ReverseInput = z.infer<typeof ReverseReceiptBodySchema>
