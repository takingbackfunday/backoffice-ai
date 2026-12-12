import { describe, expect, it } from 'vitest'
import { deriveLiveReview } from './review-live'

const base = {
  nextActions: [] as { kind: string; reason: string; evidence: string[] }[],
  unresolvedItems: [] as { amountCents: number }[],
  periods: [] as { status: string }[],
  proposedMovementCount: 0,
  depositCount: 0,
  snapshotCount: 1,
}

describe('deriveLiveReview', () => {
  it('reports no blockers when the books are clean', () => {
    const live = deriveLiveReview(base)
    expect(live.readyForHandoff).toBe(true)
    expect(live.totalPending).toBe(0)
    expect(live.stages.map(stage => stage.stage)).toEqual(['scope', 'rent', 'expenses', 'handoff'])
  })

  it('counts unresolved inflow and outflow items into their stages', () => {
    const live = deriveLiveReview({
      ...base,
      unresolvedItems: [{ amountCents: 100 }, { amountCents: -200 }, { amountCents: -300 }],
    })
    expect(live.stages.find(stage => stage.stage === 'rent')?.pending).toBe(1)
    expect(live.stages.find(stage => stage.stage === 'expenses')?.pending).toBe(2)
    expect(live.readyForHandoff).toBe(false)
  })

  it('carries action reasons and evidence into the matching stage', () => {
    const live = deriveLiveReview({
      ...base,
      nextActions: [
        { kind: 'filing_ownership', reason: 'Missing owner', evidence: ['Owner list'] },
        { kind: 'statement_coverage', reason: '312 unreconciled', evidence: ['Statements'] },
      ],
      periods: [{ status: 'unverified' }, { status: 'reconciled' }],
      snapshotCount: 0,
    })
    expect(live.stages.find(stage => stage.stage === 'scope')).toMatchObject({
      pending: 1, blockers: ['Missing owner'], evidence: ['Owner list'],
    })
    expect(live.stages.find(stage => stage.stage === 'handoff')).toMatchObject({
      pending: 2, blockers: expect.arrayContaining(['312 unreconciled']), evidence: ['Statements'],
    })
  })

  it('treats owner-attested periods as covered, not unreconciled (Phase C)', () => {
    const live = deriveLiveReview({
      ...base,
      periods: [{ status: 'owner_attested' }, { status: 'owner_attested' }, { status: 'reconciled' }],
    })
    expect(live.stages.find(stage => stage.stage === 'handoff')?.pending).toBe(0)
    expect(live.readyForHandoff).toBe(true)
    const mixed = deriveLiveReview({ ...base, periods: [{ status: 'owner_attested' }, { status: 'unverified' }] })
    expect(mixed.stages.find(stage => stage.stage === 'handoff')?.pending).toBe(1)
  })

  it('adds movement proposals and deposit activity to expenses and rent', () => {
    const live = deriveLiveReview({ ...base, proposedMovementCount: 3, depositCount: 2 })
    expect(live.stages.find(stage => stage.stage === 'expenses')?.pending).toBe(3)
    expect(live.stages.find(stage => stage.stage === 'rent')?.pending).toBe(1)
    expect(live.readyForHandoff).toBe(false)
  })
})
