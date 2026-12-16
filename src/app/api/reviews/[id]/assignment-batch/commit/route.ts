import { AssignmentBatchCommitBodySchema } from '@/lib/domain/review-schemas'
import { commitAssignmentBatch } from '@/lib/domain/broad-batch'
import { broadBatchEnabled } from '@/lib/domain/review-pilot'
import { reviewAction } from '../../../review-route'

export const POST = reviewAction(AssignmentBatchCommitBodySchema, commitAssignmentBatch, broadBatchEnabled)
