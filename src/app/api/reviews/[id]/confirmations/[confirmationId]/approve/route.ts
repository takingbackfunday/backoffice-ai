import { authedRoute } from '@/lib/api-handler'
import { ok } from '@/lib/api-response'
import { prisma } from '@/lib/prisma'
import { DomainError, missing } from '@/lib/domain/errors'
import { approveReviewConfirmation, type ReviewApplySnapshotBuilder } from '@/lib/domain/review-apply'
import { buildReviewApplySnapshot } from '@/lib/mcp/review-apply'
import { FinanceInputError } from '@/lib/mcp/finance-data'
import {
  ConfirmationParamsSchema, requireOwnedConfirmation, toReviewConfirmationDto,
  type ConfirmationParams,
} from '../../confirmation-route'

/**
 * The MCP snapshot builder speaks `FinanceInputError`; the app boundary maps
 * it onto `DomainError` so `authedRoute` returns the domain status/code
 * (foreign records mask as 404, stale/conflict facts as 409) instead of a
 * generic 500. Domain errors from the builder pass through untouched.
 */
const buildSnapshotForApproval: ReviewApplySnapshotBuilder = async (tx, userId, input) => {
  try {
    return await buildReviewApplySnapshot(tx, userId, input)
  } catch (cause) {
    if (cause instanceof FinanceInputError) {
      throw cause.message === 'Record not found.' ? missing() : new DomainError(cause.message)
    }
    throw cause
  }
}

/**
 * POST /api/reviews/[id]/confirmations/[confirmationId]/approve
 * Attended approval (SDD sdd-m4-review-act §2): the owner named by the Clerk
 * app session approves a pending confirmation. The domain operation locks
 * the row, re-validates the exact preview against current facts, and only
 * then flips it to APPROVED — its disabled/unavailable/stale refusals
 * surface verbatim, so this route is deliberately not `enabled`-gated.
 */
export const POST = authedRoute<ConfirmationParams>({
  paramsSchema: ConfirmationParamsSchema,
  handler: async ({ userId, params }) => {
    await requireOwnedConfirmation(prisma, userId, params.id, params.confirmationId)
    const approved = await approveReviewConfirmation(prisma, userId, params.confirmationId, {
      buildSnapshot: buildSnapshotForApproval,
    })
    return ok(toReviewConfirmationDto(approved))
  },
})
