import { badRequest, ok } from '@/lib/api-response'
import { reviewUpdateSchema } from '@/lib/tax-close/review-progress'
import { getReviewProgress, saveReviewProgress } from '@/lib/tax-close/review-progress-data'
import { assertStageHasNoLiveBlockers, loadLiveReview } from '@/lib/tax-close/review-live-data'
import { readJsonBody, taxCloseRoute } from '../../_lib'

export const GET = taxCloseRoute(async ({ userId, params }) => {
  const [progress, live] = await Promise.all([
    getReviewProgress(userId, params.closeId),
    loadLiveReview(userId, params.closeId),
  ])
  return ok({ ...progress, live })
})

export const PUT = taxCloseRoute(async ({ userId, params, request }) => {
  const input = reviewUpdateSchema.safeParse(await readJsonBody(request))
  if (!input.success) return badRequest('Invalid review progress.')
  const current = await getReviewProgress(userId, params.closeId)
  // Only newly-reviewed stages are gated: a stage already signed off keeps its
  // record, and the live workflow view reports any drift separately.
  const newlyReviewed = input.data.state.completedStages
    .filter(stage => !current.state.completedStages.includes(stage))
  if (newlyReviewed.length > 0) {
    const live = await loadLiveReview(userId, params.closeId)
    for (const stage of newlyReviewed) assertStageHasNoLiveBlockers(live, stage)
  }
  return ok(await saveReviewProgress(userId, params.closeId, input.data))
}, { attended: true })
