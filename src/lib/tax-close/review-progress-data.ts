import { prisma } from '@/lib/prisma'
import { TaxCloseServiceError } from './service'
import {
  isPending, reviewStateSchema, summarizeReviewProgress, type ReviewProgress, type ReviewStage,
} from './review-progress'

export async function getReviewProgress(userId: string, closeId: string): Promise<ReviewProgress> {
  const close = await prisma.taxClose.findFirst({
    where: { id: closeId, userId },
    select: { reviewProgress: { select: { revision: true, state: true } } },
  })
  if (!close) throw new TaxCloseServiceError('Tax close not found.', 404)
  const row = close.reviewProgress
  return row
    ? { revision: row.revision, state: reviewStateSchema.parse(row.state) }
    : { revision: 0, state: { items: [], completedStages: [] } }
}

export async function saveReviewProgress(userId: string, closeId: string, input: ReviewProgress): Promise<ReviewProgress> {
  const current = await getReviewProgress(userId, closeId)
  const stale = () => new TaxCloseServiceError('Review changed elsewhere. Reload before saving again.', 409)
  if (current.revision !== input.revision) throw stale()

  const revision = input.revision + 1
  const result = input.revision === 0
    ? await prisma.taxCloseReviewProgress.createMany({ data: [{ closeId, revision, state: input.state }], skipDuplicates: true })
    : await prisma.taxCloseReviewProgress.updateMany({
      where: { closeId, revision: input.revision, close: { userId } },
      data: { revision, state: input.state },
    })
  if (result.count !== 1) throw stale()
  return { revision, state: input.state }
}

/**
 * Mark one checklist stage reviewed or reopened. Refuses to mark a stage
 * reviewed while it still has open/later items, and rejects a stale revision.
 */
export async function setReviewStage(
  userId: string,
  closeId: string,
  input: { stage: ReviewStage; reviewed: boolean; revision?: number },
) {
  const current = await getReviewProgress(userId, closeId)
  if (input.revision !== undefined && input.revision !== current.revision) {
    throw new TaxCloseServiceError('Review changed elsewhere. Reload before saving again.', 409)
  }
  const completed = new Set(current.state.completedStages)
  if (input.reviewed) {
    const pending = current.state.items.filter(row => row.stage === input.stage && isPending(row))
    if (pending.length > 0) {
      throw new TaxCloseServiceError(
        `Stage has ${pending.length} pending item(s); resolve or reopen them before marking it reviewed.`,
        409,
      )
    }
    completed.add(input.stage)
  } else {
    completed.delete(input.stage)
  }
  const state = { ...current.state, completedStages: [...completed] }
  const saved = await saveReviewProgress(userId, closeId, { revision: current.revision, state })
  return { revision: saved.revision, ...summarizeReviewProgress(saved.state) }
}
