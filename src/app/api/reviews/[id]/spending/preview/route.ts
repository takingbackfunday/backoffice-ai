import { SpendingPreviewBodySchema } from '@/lib/domain/review-schemas'
import { getSpendingSummary } from '@/lib/domain/spending-summary'
import { spendingFxEnabled } from '@/lib/domain/review-pilot'
import { reviewScope } from '@/lib/domain/scope'
import { reviewAction } from '../../../review-route'

// Stage C C4: read-only spending & FX preview. Scope comes from the owned
// review's accounts/dates, never from the request body. FX is explicit-only:
// no targetCurrency means original currencies; missing rates yield nulls.
export const POST = reviewAction(SpendingPreviewBodySchema,
  async (db, userId, reviewId, input) => {
    const { scope } = await reviewScope(db, userId, reviewId)
    return getSpendingSummary(db, userId, scope, { targetCurrency: input.targetCurrency ?? null })
  },
  spendingFxEnabled)
