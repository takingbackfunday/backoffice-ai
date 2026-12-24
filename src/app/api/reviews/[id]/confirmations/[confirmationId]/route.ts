import { authedRoute } from '@/lib/api-handler'
import { ok } from '@/lib/api-response'
import { prisma } from '@/lib/prisma'
import {
  ConfirmationParamsSchema, getOwnedConfirmation, toReviewConfirmationDto,
  type ConfirmationParams,
} from '../confirmation-route'

/**
 * GET /api/reviews/[id]/confirmations/[confirmationId]
 * Loads one owner-scoped confirmation for the approval card, including the
 * stored `boundState` display facts. The `confirm` handoff parameter only
 * locates this row; reading it approves nothing.
 */
export const GET = authedRoute<ConfirmationParams>({
  paramsSchema: ConfirmationParamsSchema,
  handler: async ({ userId, params }) => {
    const confirmation = await getOwnedConfirmation(prisma, userId, params.id, params.confirmationId)
    return ok(toReviewConfirmationDto(confirmation, { includeBoundState: true }))
  },
})
