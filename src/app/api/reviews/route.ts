import { authedRoute } from '@/lib/api-handler'
import { created, ok } from '@/lib/api-response'
import { reviewPilotEnabled as enabled } from '@/lib/domain/review-pilot'
import { CreateReviewBodySchema, type ScopeInput } from '@/lib/domain/review-schemas'
import { createReview, listReviews } from '@/lib/domain/review-service'
import { prisma } from '@/lib/prisma'

export const GET = authedRoute({ enabled, handler: async ({ userId }) => ok(await listReviews(prisma, userId)) })
export const POST = authedRoute<void, ScopeInput>({
  enabled, bodySchema: CreateReviewBodySchema,
  handler: async ({ userId, body }) => created(await createReview(prisma, userId, body)),
})
