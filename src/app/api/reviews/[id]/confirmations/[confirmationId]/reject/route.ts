import { authedRoute } from '@/lib/api-handler'
import { ok } from '@/lib/api-response'
import { prisma } from '@/lib/prisma'
import { rejectReviewConfirmation } from '@/lib/domain/review-apply'
import {
  ConfirmationParamsSchema, requireOwnedConfirmation, toReviewConfirmationDto,
  type ConfirmationParams,
} from '../../confirmation-route'

/**
 * POST /api/reviews/[id]/confirmations/[confirmationId]/reject
 * Attended rejection (SDD sdd-m4-review-act §2): PENDING/APPROVED ->
 * REJECTED, idempotent on an already-REJECTED row; CONSUMED refuses in the
 * domain. No other writes.
 */
export const POST = authedRoute<ConfirmationParams>({
  paramsSchema: ConfirmationParamsSchema,
  handler: async ({ userId, params }) => {
    await requireOwnedConfirmation(prisma, userId, params.id, params.confirmationId)
    const rejected = await rejectReviewConfirmation(prisma, userId, params.confirmationId)
    return ok(toReviewConfirmationDto(rejected))
  },
})
