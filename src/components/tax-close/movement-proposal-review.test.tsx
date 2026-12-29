import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MovementProposalReview } from './movement-proposal-review'
import type { MovementProposal, ProposedMatch } from './fmt'

function match(over: Partial<ProposedMatch> = {}): Required<ProposedMatch> {
  return {
    kind: 'TRANSFER',
    fromTransactionId: 'tx-out',
    toTransactionId: 'tx-in',
    matchedCents: 50_000,
    remainderCents: 0,
    fromLeg: {
      transactionId: 'tx-out', accountId: 'acct-checking', accountName: 'Checking', accountReference: '4321',
      date: '2025-01-10', description: 'Transfer to savings', amountCents: -50_000, currency: 'USD',
    },
    toLeg: {
      transactionId: 'tx-in', accountId: 'acct-savings', accountName: 'Savings', accountReference: '9876',
      date: '2025-01-12', description: 'Transfer from checking', amountCents: 50_000, currency: 'USD',
    },
    ...over,
  }
}

function proposal(over: Partial<MovementProposal> = {}): MovementProposal {
  return { matches: [match()], unmatchedTransactionIds: ['tx-other'], ...over }
}

const render = (value: MovementProposal) => renderToStaticMarkup(<MovementProposalReview proposal={value} />)

describe('MovementProposalReview (R2-v1)', () => {
  it.each(['both', 'from', 'to'])('requests a refresh instead of showing a partial review when %s legs are missing', missing => {
    const { fromLeg, toLeg, ...legacy } = match()
    const incomplete = missing === 'both' ? legacy : missing === 'from' ? { ...legacy, toLeg } : { ...legacy, fromLeg }
    const html = render(proposal({ matches: [match(), incomplete] }))
    expect(html).toContain('Refresh')
    expect(html).toContain('Nothing was saved.')
    expect(html).not.toContain('Checking')
    expect(html).not.toContain('tx-out')
    expect(html).not.toContain('No candidate matches')
  })

  it('shows both legs with account, date, description, signed amount and currency without raw IDs', () => {
    const html = render(proposal())
    expect(html).toContain('Proposed matches (not yet saved)')
    expect(html).toContain('Transfer · matched 500.00 USD')
    expect(html).toContain('From (outflow)')
    expect(html).toContain('Checking')
    expect(html).toContain('4321')
    expect(html).toContain('2025-01-10')
    expect(html).toContain('-500.00 USD')
    expect(html).toContain('Transfer to savings')
    expect(html).toContain('To (inflow)')
    expect(html).toContain('Savings')
    expect(html).toContain('9876')
    expect(html).toContain('2025-01-12')
    expect(html).toContain('500.00 USD')
    expect(html).toContain('Transfer from checking')
    expect(html).toContain('1 match')
    expect(html).toContain('1 unmatched')
    expect(html).toContain('Read-only review.')
    expect(html).not.toContain('tx-out')
    expect(html).not.toContain('tx-in')
    expect(html).not.toContain('<button')
    expect(html).not.toContain('<a ')
  })

  it('labels card settlements and shows a non-zero remainder on the larger leg', () => {
    const html = render(proposal({
      matches: [match({ kind: 'CARD_SETTLEMENT', matchedCents: 30_000, remainderCents: 20_000 })],
      unmatchedTransactionIds: [],
    }))
    expect(html).toContain('Card settlement · matched 300.00 USD')
    expect(html).toContain('remainder on larger leg 200.00 USD')
    expect(html).toContain('0 unmatched')
    expect(html).not.toContain('remainder on larger leg 200.00 USD · remainder')
  })

  it('omits the remainder line when zero', () => {
    expect(render(proposal())).not.toContain('remainder on larger leg')
  })

  it('shows an explicit empty message and still says nothing was saved', () => {
    const html = render(proposal({ matches: [], unmatchedTransactionIds: ['tx-a', 'tx-b'] }))
    expect(html).toContain('No candidate matches found. Nothing was saved.')
    expect(html).toContain('0 matches')
    expect(html).toContain('2 unmatched')
    expect(html).not.toContain('<button')
  })

  it('caps long lists at 50 while reporting the full candidate count', () => {
    const matches = Array.from({ length: 51 }, (_, index) => match({
      fromTransactionId: `out-${index}`, toTransactionId: `in-${index}`,
    }))
    const html = render(proposal({ matches, unmatchedTransactionIds: [] }))
    expect(html).toContain('Showing first 50 of 51 candidate matches.')
    expect(html.split('From (outflow)').length - 1).toBe(50)
    expect(html).not.toContain('out-50')
  })

  it('uses a fallback when a description is blank', () => {
    const base = match()
    const html = render(proposal({
      matches: [match({ fromLeg: { ...base.fromLeg, description: '' } })],
    }))
    expect(html).toContain('No description')
  })
})

describe('Owner confirmation eligibility', () => {
  const renderReview = (value: MovementProposal) => renderToStaticMarkup(
    <MovementProposalReview proposal={value} closeId="close-1" onConfirm={() => {}} />,
  )
  const candidate = { ...match(), reviewHash: 'a'.repeat(64), refundLabelConflict: true }
  const reviewed = proposal({ closeId: 'close-1', closeUpdatedAt: '2026-01-01T00:00:00.000Z', matches: [candidate] })
  it('calls out refund-label conflicts at the pair', () => {
    const html = renderReview(reviewed)
    expect(html).toContain('The incoming entry is labeled as a refund')
    expect(html).toContain('Confirm transfer')
  })
  it('never offers a write from an incomplete, blocked, stale-scope or unequal review', () => {
    for (const value of [
      { ...reviewed, closeId: 'other' }, { ...reviewed, closeUpdatedAt: undefined },
      ...[{ reviewHash: null }, { blockedReason: 'Locked' }, { fromLeg: undefined },
        { remainderCents: 1 }, { matchedCents: 10 }, { toTransactionId: 'not-reviewed' },
        { toLeg: { ...candidate.toLeg, currency: 'CAD' } }].map(changes =>
        ({ ...reviewed, matches: [{ ...candidate, ...changes }] })),
    ]) expect(renderReview(value)).not.toContain('<button')
  })
})
