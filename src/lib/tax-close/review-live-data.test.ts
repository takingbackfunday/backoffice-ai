import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  taxCloseFindFirst: vi.fn(),
  closeSnapshotCount: vi.fn(),
  assessTaxClose: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    taxClose: { findFirst: mocks.taxCloseFindFirst },
    closeSnapshot: { count: mocks.closeSnapshotCount },
  },
}))
vi.mock('./report', () => ({ assessTaxClose: mocks.assessTaxClose }))

import { assertStageHasNoLiveBlockers, liveReviewInput, loadLiveReview } from './review-live-data'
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
      depositCount: 0,
      snapshotCount: 2,
    })
  })
})

describe('loadLiveReview', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.taxCloseFindFirst.mockResolvedValue({ id: 'close-1', userId: 'user-1' })
    mocks.assessTaxClose.mockResolvedValue({
      nextActions: [],
      report: { unresolvedItems: [], reconciliation: { periods: [] } },
      movementReview: { proposedCount: 0 },
    })
  })

  it.each([0, 2])('checks handoff readiness with %i owned snapshots', async count => {
    mocks.closeSnapshotCount.mockResolvedValue(count)
    const result = await loadLiveReview('user-1', 'close-1')
    expect(mocks.taxCloseFindFirst).toHaveBeenCalledWith({ where: { id: 'close-1', userId: 'user-1' } })
    expect(mocks.closeSnapshotCount).toHaveBeenCalledWith({ where: { closeId: 'close-1', userId: 'user-1' } })
    expect(result.readyForHandoff).toBe(count > 0)
  })

  it('rejects a missing close with 404 before counting', async () => {
    mocks.taxCloseFindFirst.mockResolvedValue(null)
    await expect(loadLiveReview('user-1', 'missing')).rejects.toMatchObject({ status: 404, message: 'Record not found.' })
    expect(mocks.closeSnapshotCount).not.toHaveBeenCalled()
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
