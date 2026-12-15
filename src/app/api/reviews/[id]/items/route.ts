import { PatchReviewItemBodySchema } from '@/lib/domain/review-schemas'
import { setReviewItem } from '@/lib/domain/review-service'
import { reviewAction } from '../../review-route'

export const PATCH = reviewAction(PatchReviewItemBodySchema, setReviewItem)
