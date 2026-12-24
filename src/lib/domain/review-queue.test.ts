import { describe, expect, it } from 'vitest'
import {
  decisionLabel,
  nextDecisionItem,
  orderedQueueItems,
  queueItemDescription,
  reviewCoverageNote,
  reviewDecisionCounts,
  reviewNextAction,
  type QueueItemLike,
  type ReviewNextActionInput,
} from './review-queue'

function item(over: Partial<QueueItemLike> & Pick<QueueItemLike, 'itemType' | 'itemKey'>): QueueItemLike {
  return {
    disposition: 'OPEN',
    rowCount: 1,
    rows: [{ date: '2026-12-15', description: 'Entry' }],
    ...over,
  }
}

describe('review decision queue policy', () => {
  it('orders by type rank regardless of input order', () => {
    const items = [
      item({ itemType: 'UNDECIDED_ASSIGNMENT', itemKey: 'u' }),
      item({ itemType: 'OUTLIER_TX', itemKey: 't' }),
      item({ itemType: 'CATEGORY_GROUP', itemKey: 'g' }),
      item({ itemType: 'RENT_CREDIT_EXCEPTION', itemKey: 'r' }),
      item({ itemType: 'OVERLAP_AMBIGUOUS', itemKey: 'o' }),
    ]
    expect(orderedQueueItems(items).map(i => i.itemKey)).toEqual(['o', 'r', 'g', 't', 'u'])
  })

  it('counts unresolved as open plus deferred, with open reported separately', () => {
    const items = [
      item({ itemType: 'OUTLIER_TX', itemKey: 'a' }),
      item({ itemType: 'OUTLIER_TX', itemKey: 'b' }),
      item({ itemType: 'OUTLIER_TX', itemKey: 'c', disposition: 'DEFERRED' }),
      item({ itemType: 'OUTLIER_TX', itemKey: 'd', disposition: 'DISMISSED' }),
    ]
    expect(reviewDecisionCounts(items)).toEqual({ open: 2, deferred: 1, dismissed: 1, unresolved: 3 })
  })

  it('presents the first OPEN decision before any deferred one', () => {
    const items = [
      item({ itemType: 'OVERLAP_AMBIGUOUS', itemKey: 'deferred-first', disposition: 'DEFERRED' }),
      item({ itemType: 'UNDECIDED_ASSIGNMENT', itemKey: 'open-later' }),
    ]
    expect(nextDecisionItem(items)?.itemKey).toBe('open-later')
  })

  it('falls back to the first deferred decision, then to null', () => {
    const deferred = [
      item({ itemType: 'UNDECIDED_ASSIGNMENT', itemKey: 'u', disposition: 'DEFERRED' }),
      item({ itemType: 'OVERLAP_AMBIGUOUS', itemKey: 'o', disposition: 'DEFERRED' }),
    ]
    expect(nextDecisionItem(deferred)?.itemKey).toBe('o')
    expect(nextDecisionItem(deferred.map(i => ({ ...i, disposition: 'DISMISSED' as const })))).toBeNull()
    expect(nextDecisionItem([])).toBeNull()
  })

  it('shortens labels by collapsing whitespace and capping at 80 characters', () => {
    const long = item({
      itemType: 'OUTLIER_TX',
      itemKey: 'tx:1',
      rows: [{ date: '2026-12-01', description: `  ${'A very long merchant description with   extra spaces '.repeat(4)}` }],
    })
    const label = decisionLabel(long)
    expect(label.length).toBeLessThanOrEqual(80)
    expect(label).not.toContain('  ')
    expect(queueItemDescription(item({ itemType: 'CATEGORY_GROUP', itemKey: 'g', rowCount: 3 })))
      .toBe('category group · Entry · 3 entries')
  })
})

describe('review next action', () => {
  const base: ReviewNextActionInput = {
    truncated: false,
    intervalCoverageEnabled: true,
    mismatchCount: 0,
    gapCount: 0,
    open: 0,
    liveStatus: 'IN_PROGRESS',
    canComplete: true,
  }

  it.each([
    ['partial check wins over every other signal', { truncated: true, mismatchCount: 2, gapCount: 1, open: 3 }, 'NARROW_SCOPE'],
    ['a disabled interval check is not an evidence request', { intervalCoverageEnabled: false, mismatchCount: 1, gapCount: 1, open: 1 }, 'COVERAGE_UNAVAILABLE'],
    ['mismatch wins over unverified evidence and open decisions', { mismatchCount: 1, gapCount: 1, open: 1, canComplete: false }, 'RESOLVE_STATEMENT_MISMATCH'],
    ['unverified evidence wins over an open decision', { gapCount: 2, open: 1, canComplete: false }, 'ADD_EVIDENCE'],
    ['an open decision wins over finishing', { open: 2, canComplete: false }, 'OPEN_DECISION'],
    ['open work on a finished-with-items review still asks for the decision first', { open: 1, liveStatus: 'COMPLETED_WITH_OPEN_ITEMS', canComplete: false }, 'OPEN_DECISION'],
    ['in progress and clean', {}, 'FINISH_IN_APP'],
    ['in progress with only deferred work left', { canComplete: false }, 'FINISH_WITH_OPEN_ITEMS'],
    ['finished with open items and nothing OPEN', { liveStatus: 'COMPLETED_WITH_OPEN_ITEMS', canComplete: false }, 'REVIEW_REMAINING'],
    ['finished cleanly', { liveStatus: 'COMPLETED' }, 'DONE'],
  ] as const)('%s', (_name, over, kind) => {
    expect(reviewNextAction({ ...base, ...over }).kind).toBe(kind)
  })

  it('includes the waited-on count in the message', () => {
    expect(reviewNextAction({ ...base, open: 3 }).message).toContain('3 open decisions')
    expect(reviewNextAction({ ...base, gapCount: 1 }).message).toContain('1 unverified account')
  })
})

describe('review coverage note', () => {
  it('says the check is unavailable, not that evidence is missing, when intervals are off', () => {
    const note = reviewCoverageNote({
      coverage: [{ accountId: 'a', evidence: 'unverified' } as never],
      intervalCoverageEnabled: false,
      queueTotal: 4,
    })
    expect(note).toContain('unavailable')
    expect(note).toContain('missing evidence has not been established')
  })

  it('reports mismatched and unverified accounts separately', () => {
    const note = reviewCoverageNote({
      coverage: [
        { evidence: 'mismatched' },
        { evidence: 'unverified' },
        { evidence: 'full' },
      ],
      intervalCoverageEnabled: true,
      queueTotal: 4,
    })
    expect(note).toContain('statement mismatch')
    expect(note).toContain('also unverified for 1 of 3 accounts')
  })

  it('does not claim bank reconciliation from a full source-declared tier', () => {
    const note = reviewCoverageNote({
      coverage: [{ evidence: 'full', statementIntervalTier: 'source-declared' }],
      intervalCoverageEnabled: true,
      queueTotal: 4,
    })
    expect(note).toContain('source-declared')
    expect(note).toContain('only an explicit RECONCILED period')
  })

  it('reports an empty scope explicitly instead of implying verified inactivity', () => {
    const note = reviewCoverageNote({
      coverage: [{ evidence: 'unverified' }],
      intervalCoverageEnabled: true,
      queueTotal: 0,
    })
    expect(note).toContain('No bank records were found in this period.')
  })
})
