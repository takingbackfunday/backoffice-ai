import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  SavedMovementMatchesView, unmatchBlockReason,
} from './movement-match-recovery'
import type { CloseMovementMatches, SavedMovementMatch, ProposedMatchLeg } from './fmt'

function leg(over: Partial<ProposedMatchLeg> = {}): ProposedMatchLeg {
  return {
    transactionId: 'tx-out', accountId: 'acct-checking', accountName: 'Checking', accountReference: '4321',
    date: '2025-01-10', description: 'Transfer to savings', amountCents: -50_000, currency: 'USD', ...over,
  }
}

function match(over: Partial<SavedMovementMatch> = {}): SavedMovementMatch {
  return {
    id: 'match-secret-id', kind: 'TRANSFER', matchedCents: 50_000, remainderCents: 0,
    createdAt: '2025-01-12T00:00:00.000Z',
    fromLeg: leg(),
    toLeg: leg({
      transactionId: 'tx-in', accountId: 'acct-savings', accountName: 'Savings', accountReference: '9876',
      date: '2025-01-12', description: 'Transfer from checking', amountCents: 50_000,
    }),
    ...over,
  }
}

function view(over: Partial<CloseMovementMatches> = {}): CloseMovementMatches {
  return {
    closeId: 'close-1', closeUpdatedAt: '2025-01-12T00:00:00.000Z', editable: true,
    lockedThroughDate: null, matches: [match()], ...over,
  }
}

const render = (value: CloseMovementMatches | null, props: Partial<Parameters<typeof SavedMovementMatchesView>[0]> = {}) =>
  renderToStaticMarkup(<SavedMovementMatchesView view={value} loading={false} busy={false} error={null} notice={null}
    onUnmatch={vi.fn()} onRefresh={vi.fn()} {...props} />)

describe('SavedMovementMatchesView', () => {
  it('shows both legs and an Unmatch action on an editable unlocked close without raw IDs', () => {
    const html = render(view())
    expect(html).toContain('Saved matches')
    expect(html).toContain('Transfer · matched 500.00 USD')
    expect(html).toContain('Checking')
    expect(html).toContain('Savings')
    expect(html).toContain('-500.00 USD')
    expect(html).toContain('Transfer from checking')
    expect(html).toContain('>Unmatch</button>')
    expect(html).not.toContain('match-secret-id')
    expect(html).not.toContain('tx-out')
    expect(html).not.toContain('tx-in')
  })

  it('explains a finalized close instead of offering a dead-end Unmatch button', () => {
    const value = view({ editable: false })
    expect(unmatchBlockReason(value, value.matches[0])).toContain('finalized')
    const html = render(value)
    expect(html).toContain('This close is finalized. Saved matches cannot be removed.')
    expect(html).not.toContain('>Unmatch</button>')
  })

  it('explains the locked period for a match with an entry on or before the lock date', () => {
    const value = view({ lockedThroughDate: '2025-01-10' })
    expect(unmatchBlockReason(value, value.matches[0])).toContain('bookkeeping period for 2025-01-10 is locked')
    const html = render(value)
    expect(html).toContain('Review the lock in Tax Hub')
    expect(html).not.toContain('>Unmatch</button>')
  })

  it('allows unmatch when both entries are after the lock date', () => {
    const value = view({ lockedThroughDate: '2024-12-31' })
    expect(unmatchBlockReason(value, value.matches[0])).toBeNull()
    expect(render(value)).toContain('>Unmatch</button>')
  })

  it('does not offer unmatch when a saved match leg is unavailable', () => {
    const value = view({ matches: [match({ toLeg: null })] })
    expect(unmatchBlockReason(value, value.matches[0])).toContain('Match details are unavailable')
    const html = render(value)
    expect(html).toContain('Match details are unavailable')
    expect(html).not.toContain('>Unmatch</button>')
    expect(html).not.toContain('tx-in')
  })

  it('shows an explicit empty state and an error when loading failed', () => {
    expect(render(view({ matches: [] }))).toContain('No saved transfer or card-settlement matches')
    expect(render(null, { error: 'Could not load saved matches.', loading: false })).toContain('Could not load saved matches.')
    expect(render(null, { loading: true })).toContain('Loading saved matches')
  })
})
