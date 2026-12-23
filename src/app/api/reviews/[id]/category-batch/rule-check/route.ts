import { RuleCheckBodySchema } from '@/lib/domain/review-schemas'
import { checkReviewRules } from '@/lib/domain/review-rules'
import { reviewRulesEnabled } from '@/lib/domain/review-pilot'
import { reviewAction } from '../../../review-route'

export const POST = reviewAction(RuleCheckBodySchema,
  (db, userId, reviewId, body) => checkReviewRules(db, userId, reviewId, body.transactionIds),
  reviewRulesEnabled)
