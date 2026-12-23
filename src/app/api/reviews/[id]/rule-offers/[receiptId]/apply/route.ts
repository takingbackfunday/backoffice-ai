import { z } from 'zod'
import { authedRoute } from '@/lib/api-handler'
import { ok } from '@/lib/api-response'
import { prisma } from '@/lib/prisma'
import { reviewPilotEnabled, reviewRulesEnabled } from '@/lib/domain/review-pilot'
import { RuleOfferApplyBodySchema } from '@/lib/domain/review-schemas'
import { applyRuleOffer } from '@/lib/domain/review-rules'

export const POST = authedRoute<{ id: string; receiptId: string }, z.infer<typeof RuleOfferApplyBodySchema>>({
  enabled: () => reviewPilotEnabled() && reviewRulesEnabled(),
  paramsSchema: z.object({ id: z.string().min(1), receiptId: z.string().min(1) }),
  bodySchema: RuleOfferApplyBodySchema,
  handler: async ({ userId, params, body }) =>
    ok(await applyRuleOffer(prisma, userId, params.id, params.receiptId, body)),
})
