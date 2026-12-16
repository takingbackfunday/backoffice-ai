import { InvoiceFollowupBodySchema } from '@/lib/domain/review-schemas'
import { buildReminderDraft } from '@/lib/domain/invoice-followup'
import { freelancerEnabled } from '@/lib/domain/review-pilot'
import { reviewScope } from '@/lib/domain/scope'
import { reviewAction } from '../../../review-route'

// Stage C C3: editable reminder draft only (DRAFT_NOT_SENT). No email is
// sent here; dispatch is Stage D.
export const POST = reviewAction(InvoiceFollowupBodySchema,
  async (db, userId, reviewId, input) => {
    const { scope } = await reviewScope(db, userId, reviewId)
    return buildReminderDraft(db, userId, input.invoiceId, scope)
  },
  freelancerEnabled)
