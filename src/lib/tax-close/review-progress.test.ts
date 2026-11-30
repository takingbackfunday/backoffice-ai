import { describe, expect, it } from 'vitest'
import { reviewUpdateSchema, summarizeReviewProgress, type ReviewItem } from './review-progress'

const item: ReviewItem = {
  id: 'b674333f-b8e7-4a6e-a860-d4799ad42844', stage: 'rent', property: 'Example rental',
  title: 'Was this deposit refundable?', current: 'Unclassified', proposed: 'Split rent and deposit',
  note: 'Private answer', status: 'later',
}

describe('draft review progress', () => {
  it('starts with scope and counts deferred work without exposing notes or item text', () => {
    expect(summarizeReviewProgress({ items: [], completedStages: [] }).nextStage).toBe('scope')
    const summary = summarizeReviewProgress({ items: [item], completedStages: ['scope'] })
    expect(summary.nextStage).toBe('rent')
    expect(summary.stages[1]).toMatchObject({ id: 'rent', pending: 1, forPreparer: 0, reviewed: false })
    expect(JSON.stringify(summary)).not.toContain(item.note)
    expect(JSON.stringify(summary)).not.toContain(item.title)
  })

  it('distinguishes preparer items from pending items and blocks premature completion', () => {
    const state = { items: [item], completedStages: ['scope', 'rent'] }
    expect(reviewUpdateSchema.safeParse({ revision: 1, state }).success).toBe(false)
    const delegated = reviewUpdateSchema.parse({ revision: 1, state: { ...state, items: [{ ...item, status: 'preparer' }] } })
    const summary = summarizeReviewProgress(delegated.state)
    expect(summary.nextStage).toBe('expenses')
    expect(summary.stages[1]).toMatchObject({ id: 'rent', pending: 0, forPreparer: 1, reviewed: true })
  })

  it('rejects duplicate items and stages', () => {
    expect(reviewUpdateSchema.safeParse({ revision: 0, state: { items: [item, item], completedStages: [] } }).success).toBe(false)
    expect(reviewUpdateSchema.safeParse({ revision: 0, state: { items: [], completedStages: ['scope', 'scope'] } }).success).toBe(false)
  })
})
