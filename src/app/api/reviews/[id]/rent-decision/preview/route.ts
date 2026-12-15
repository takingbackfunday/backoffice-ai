import { RentDecisionPreviewBodySchema } from '@/lib/domain/review-schemas'
import { previewRentDecision } from '@/lib/domain/rent-deposit-commit'
import { reviewAction } from '../../../review-route'

export const POST = reviewAction(RentDecisionPreviewBodySchema, previewRentDecision)
