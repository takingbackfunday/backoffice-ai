import { InvoiceFollowupBodySchema } from '@/lib/domain/review-schemas'
import { getInvoiceCandidateCredits } from '@/lib/domain/invoice-followup'
import { freelancerEnabled } from '@/lib/domain/review-pilot'
import { reviewScope } from '@/lib/domain/scope'
import { reviewAction } from '../../../review-route'

// Stage C C3: read-only candidate-credit preview. Scope comes from the
// owned review's accounts/dates, never from the request body.
export const POST = reviewAction(InvoiceFollowupBodySchema,
  async (db, userId, reviewId, input) => {
    const { scope } = await reviewScope(db, userId, reviewId)
    return getInvoiceCandidateCredits(db, userId, input.invoiceId, scope)
  },
  freelancerEnabled)
