import { authedRoute } from '@/lib/api-handler'
import { ok } from '@/lib/api-response'
import { freelancerEnabled, reviewPilotEnabled } from '@/lib/domain/review-pilot'
import { listOpenClientInvoices } from '@/lib/domain/invoice-followup'
import { reviewScope } from '@/lib/domain/scope'
import { prisma } from '@/lib/prisma'

// Stage C C3: open CLIENT invoices for the freelancer follow-up picker
// (flag-gated, read-only). Verifies the review exists and is owned first.
export const GET = authedRoute<{ id: string }>({
  enabled: () => reviewPilotEnabled() && freelancerEnabled(),
  handler: async ({ userId, params }) => {
    await reviewScope(prisma, userId, params.id)
    return ok(await listOpenClientInvoices(prisma, userId))
  },
})
