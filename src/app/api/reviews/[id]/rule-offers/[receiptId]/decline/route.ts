import { z } from 'zod'
import { authedRoute } from '@/lib/api-handler'
import { ok } from '@/lib/api-response'
import { prisma } from '@/lib/prisma'
import { reviewPilotEnabled, reviewRulesEnabled } from '@/lib/domain/review-pilot'
import { declineRuleOffer } from '@/lib/domain/review-rules'

export const POST = authedRoute<{ id: string; receiptId: string }>({
  enabled: () => reviewPilotEnabled() && reviewRulesEnabled(),
  paramsSchema: z.object({ id: z.string().min(1), receiptId: z.string().min(1) }),
  handler: async ({ userId, params }) =>
    ok(await declineRuleOffer(prisma, userId, params.id, params.receiptId)),
})
