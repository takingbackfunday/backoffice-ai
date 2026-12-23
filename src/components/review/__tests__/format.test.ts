import { describe, expect, it } from 'vitest'
import {
  assignmentLine, finishOpenReasons, hasChangesSinceReview, lastReviewedLabel,
  statementSummaryLine, transactionSummaryLine, transactionsLeft,
} from '../format'

describe('review summary lines', () => {
  const base = {
    openItems: 3, deferred: 1, dismissed: 2, gapCount: 2, statementMismatchCount: 1,
    coverage: [
      { evidence: 'full' as const },
      { evidence: 'full' as const },
      { evidence: 'unverified' as const },
      { evidence: 'unverified' as const },
      { evidence: 'mismatched' as const },
    ],
  }

  it('counts N left without adding deferred twice', () => {
    expect(transactionsLeft(base)).toBe(2)
    expect(transactionSummaryLine(base)).toBe('2 left · 1 later · 2 dismissed')
  })

  it('says imported entries handled when nothing is left, deferred or dismissed', () => {
    expect(transactionSummaryLine({ ...base, openItems: 0, deferred: 0, dismissed: 0 })).toBe('Imported entries handled')
    expect(transactionSummaryLine({ ...base, openItems: 1, deferred: 1, dismissed: 0 })).toBe('1 later')
    expect(transactionSummaryLine({ ...base, openItems: 2, deferred: 0, dismissed: 0 })).toBe('2 left')
  })

  it('never claims all handled for a truncated scope, even with an empty first 10,000', () => {
    const truncated = { queue: { truncated: true } }
    expect(transactionSummaryLine({ ...base, openItems: 0, deferred: 0, dismissed: 0, ...truncated }))
      .toBe('Handled in first 10,000 records — partial check')
    expect(transactionSummaryLine({ ...base, openItems: 0, deferred: 0, dismissed: 0, ...truncated }))
      .not.toContain('Imported entries handled')
    expect(transactionSummaryLine({ ...base, openItems: 3, deferred: 1, dismissed: 0, ...truncated }))
      .toBe('2 left · 1 later · partial (first 10,000 records only)')
  })

  it('summarizes statements from evidence counts', () => {
    expect(statementSummaryLine(base)).toBe('2 of 5 accounts covered · 2 coverage unverified · 1 mismatched')
    expect(statementSummaryLine({ ...base, coverage: [{ evidence: 'full' as const }] })).toBe('1 of 1 account covered')
  })

  it('lists finish reasons without dismissed blocking a clean finish', () => {
    expect(finishOpenReasons(base)).toEqual(['2 left', '1 later', '2 coverage unverified', '1 statement mismatch'])
    expect(finishOpenReasons({ ...base, openItems: 1, deferred: 0, gapCount: 0 }, 1)).toContain('1 undecided assignment still open')
    expect(finishOpenReasons(base, 2)).toContain('2 undecided assignments still open')
    expect(finishOpenReasons({ ...base, openItems: 0, deferred: 0, dismissed: 3, gapCount: 0, coverage: [{ evidence: 'full' as const }] })).toEqual([])
  })

  it('describes unassigned entries without saying "Assigned to Unassigned"', () => {
    expect(assignmentLine('Unassigned')).toBe('Not assigned yet')
    expect(assignmentLine('Oak Street')).toBe('Assigned to Oak Street')
    expect(assignmentLine('No project')).toBe('Assigned to No project')
  })

  it('formats last reviewed and change flags', () => {
    expect(lastReviewedLabel({ lastReviewedAt: '2026-12-10T09:30:00.000Z' })).toBe('Last reviewed 2026-12-10')
    expect(lastReviewedLabel({ lastReviewedAt: null })).toBeNull()
    expect(lastReviewedLabel({})).toBeNull()
    expect(hasChangesSinceReview({ changedSinceReview: true })).toBe(true)
    expect(hasChangesSinceReview({})).toBe(false)
  })
})
