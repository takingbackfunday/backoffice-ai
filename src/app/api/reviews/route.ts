import { authedRoute } from '@/lib/api-handler'
import { created, ok } from '@/lib/api-response'
import { reviewPilotEnabled as enabled } from '@/lib/domain/review-pilot'
import { CreateReviewBodySchema, type ScopeInput } from '@/lib/domain/review-schemas'
import { createReview, listReviews } from '@/lib/domain/review-service'
import { prisma } from '@/lib/prisma'
import { scopeOptions } from '@/lib/account-labels'

export const GET = authedRoute({ enabled, handler: async ({ userId }) => {
  const list = await listReviews(prisma, userId)
  return ok({ ...list, accounts: scopeOptions(list.accounts) })
} })
export const POST = authedRoute<void, ScopeInput>({
  enabled, bodySchema: CreateReviewBodySchema,
  handler: async ({ userId, body }) => created(await createReview(prisma, userId, body)),
})
