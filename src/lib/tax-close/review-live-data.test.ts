import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import { assertStageHasNoLiveBlockers, liveReviewInput } from './review-live-data'
import type { LiveReview } from './review-live'

const live = (pending: number, blockers: string[] = []): LiveReview => ({
  stages: [{ stage: 'scope', pending, blockers, evidence: [] }],
  totalPending: pending,
  readyForHandoff: pending === 0,
})

describe('liveReviewInput', () => {
  it('maps the assessment into the live-review inputs', () => {
    const assessment = {
      nextActions: [{ kind: 'filing_ownership', reason: 'Missing owner', evidence: ['Owner list'] }],
      report: {
        unresolvedItems: [{ transactionId: 'tx-1', amountCents: -500, reason: 'no allocation set' }],
        reconciliation: { periods: [{ status: 'unverified' }] },
        depositBalances: [{ depositRef: 'dep-1', deltaCents: 100 }],
      },
      movementReview: { proposedCount: 3, refundLabelConflictCount: 1, refundLabelConflicts: [] },
    }
    expect(liveReviewInput(assessment as never, 2)).toEqual({
      nextActions: assessment.nextActions,
      unresolvedItems: assessment.report.unresolvedItems,
      periods: assessment.report.reconciliation.periods,
      proposedMovementCount: 3,
      depositCount: 1,
      snapshotCount: 2,
    })
  })
})

describe('assertStageHasNoLiveBlockers', () => {
  it('passes when the stage has no live blocker', () => {
    expect(() => assertStageHasNoLiveBlockers(live(0), 'scope')).not.toThrow()
  })

  it('ignores stages that carry no live entry', () => {
    expect(() => assertStageHasNoLiveBlockers(live(0), 'rent')).not.toThrow()
  })

  it('refuses with a 409 that lists the stage blockers and is tagged live_blockers', () => {
    try {
      assertStageHasNoLiveBlockers(live(1, ['Missing owner', 'Unresolved items']), 'scope')
      expect.unreachable('expected a live-blocker refusal')
    } catch (error) {
      expect(error).toMatchObject({ status: 409, code: 'live_blockers' })
      expect((error as Error).message).toContain('1 live blocker')
      expect((error as Error).message).toContain('Missing owner')
    }
  })
})
