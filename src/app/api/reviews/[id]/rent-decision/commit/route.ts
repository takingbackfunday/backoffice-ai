import { RentDecisionCommitBodySchema } from '@/lib/domain/review-schemas'
import { commitRentDecision } from '@/lib/domain/rent-deposit-commit'
import { reviewAction } from '../../../review-route'

export const POST = reviewAction(RentDecisionCommitBodySchema, commitRentDecision)
