import { badRequest, ok } from '@/lib/api-response'
import { reviewUpdateSchema } from '@/lib/tax-close/review-progress'
import { getReviewProgress, saveReviewProgress } from '@/lib/tax-close/review-progress-data'
import { readJsonBody, taxCloseRoute } from '../../_lib'

export const GET = taxCloseRoute(async ({ userId, params }) => {
  return ok(await getReviewProgress(userId, params.closeId))
})

export const PUT = taxCloseRoute(async ({ userId, params, request }) => {
  const input = reviewUpdateSchema.safeParse(await readJsonBody(request))
  if (!input.success) return badRequest('Invalid review progress.')
  return ok(await saveReviewProgress(userId, params.closeId, input.data))
}, { attended: true })
