import { authedRoute } from '@/lib/api-handler'
import { ok } from '@/lib/api-response'
import { reviewPilotEnabled as enabled } from '@/lib/domain/review-pilot'
import { PatchReviewBodySchema } from '@/lib/domain/review-schemas'
import { patchReview, reviewDetail } from '@/lib/domain/review-service'
import { prisma } from '@/lib/prisma'
import { reviewAction } from '../review-route'

export const GET = authedRoute<{ id: string }>({
  enabled, handler: async ({ userId, params }) => ok(await reviewDetail(prisma, userId, params.id)),
})
export const PATCH = reviewAction(PatchReviewBodySchema, patchReview)
