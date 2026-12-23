import { AssignmentBatchCommitBodySchema } from '@/lib/domain/review-schemas'
import { commitAssignmentBatch } from '@/lib/domain/broad-batch'
import { reviewAction } from '../../../review-route'

export const POST = reviewAction(AssignmentBatchCommitBodySchema, commitAssignmentBatch)
