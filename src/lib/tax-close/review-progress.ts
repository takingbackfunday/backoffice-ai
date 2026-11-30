import { z } from 'zod/v4'

export const reviewStages = [
  { id: 'scope', label: 'Confirm properties' },
  { id: 'rent', label: 'Review rent & deposits' },
  { id: 'expenses', label: 'Review expenses & transfers' },
  { id: 'handoff', label: 'Prepare draft handoff' },
] as const

const stageId = z.enum(['scope', 'rent', 'expenses', 'handoff'])
export const reviewItemStatus = z.enum(['open', 'later', 'answered', 'preparer'])
const item = z.object({
  id: z.uuid(),
  stage: stageId,
  property: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(200),
  current: z.string().trim().max(1000),
  proposed: z.string().trim().max(1000),
  note: z.string().trim().max(2000),
  status: reviewItemStatus,
})

export const reviewStateSchema = z.object({
  items: z.array(item).max(100),
  completedStages: z.array(stageId).max(4),
}).refine(state => new Set(state.items.map(row => row.id)).size === state.items.length &&
  new Set(state.completedStages).size === state.completedStages.length, 'Duplicate review IDs.')
  .refine(state => !state.items.some(row => isPending(row) && state.completedStages.includes(row.stage)),
    'Reopen a stage before leaving an item pending.')

export const reviewUpdateSchema = z.object({ revision: z.int().min(0).max(2_147_483_646), state: reviewStateSchema })

export type ReviewProgress = z.infer<typeof reviewUpdateSchema>
export type ReviewItem = z.infer<typeof item>
export type ReviewStage = z.infer<typeof stageId>

export function isPending(row: ReviewItem) {
  return row.status === 'open' || row.status === 'later'
}

export function nextReviewStage(state: ReviewProgress['state']) {
  return reviewStages.find(stage => !state.completedStages.includes(stage.id))
}

export function summarizeReviewProgress(state: ReviewProgress['state']) {
  return {
    nextStage: nextReviewStage(state)?.id ?? null,
    stages: reviewStages.map(stage => {
      const items = state.items.filter(row => row.stage === stage.id)
      return {
        ...stage,
        reviewed: state.completedStages.includes(stage.id),
        pending: items.filter(isPending).length,
        forPreparer: items.filter(row => row.status === 'preparer').length,
      }
    }),
  }
}
