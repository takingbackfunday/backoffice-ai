import { describe, expect, it } from 'vitest'
import { PatchReviewBodySchema } from './review-schemas'

describe('PatchReviewBodySchema preparedVersion', () => {
  it.each(['COMPLETED', 'COMPLETED_WITH_OPEN_ITEMS'] as const)('requires preparedVersion to finish with %s', status => {
    expect(PatchReviewBodySchema.safeParse({ status }).success).toBe(false)
    expect(PatchReviewBodySchema.safeParse({ status, preparedVersion: 'pv-1' }).success).toBe(true)
  })

  it('does not require preparedVersion to reopen or edit scope', () => {
    expect(PatchReviewBodySchema.safeParse({ status: 'IN_PROGRESS' }).success).toBe(true)
    expect(PatchReviewBodySchema.safeParse({ periodLabel: 'Renamed' }).success).toBe(true)
    expect(PatchReviewBodySchema.safeParse({ accountIds: ['a1'] }).success).toBe(true)
  })
})
