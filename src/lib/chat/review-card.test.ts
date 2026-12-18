import { describe, expect, it } from 'vitest'
import { parseReviewCard, reviewCardHref, reviewCardFromToolResult, type ReviewCardPayload } from './review-card'

const valid: ReviewCardPayload = {
  reviewId: 'review-1',
  itemKey: 'rent_credit:tx-1',
  itemType: 'RENT_CREDIT_EXCEPTION',
  title: 'Review 2026-12',
  summary: 'Status UNPAID. Open the review for the full detail.',
  facts: [],
}

// T23: rich-card payloads are validated before they reach the DOM; hrefs are
// always rebuilt from reviewId/itemKey, never trusted from tool output.
describe('T23 review card validation (HA-U7)', () => {
  it('accepts a well-formed payload and rebuilds the deep link', () => {
    expect(parseReviewCard(valid)).toEqual(valid)
    expect(reviewCardHref(valid)).toBe('/review/review-1?item=rent_credit%3Atx-1')
    expect(reviewCardHref({ ...valid, itemKey: null })).toBe('/review/review-1')
  })

  it('rejects malformed, overlong, unknown-field and injection payloads', () => {
    expect(parseReviewCard(null)).toBeNull()
    expect(parseReviewCard('review-1')).toBeNull()
    expect(parseReviewCard({ ...valid, reviewId: '' })).toBeNull()
    expect(parseReviewCard({ ...valid, title: 'x'.repeat(121) })).toBeNull()
    expect(parseReviewCard({ ...valid, itemKey: 'x'.repeat(201) })).toBeNull()
    expect(parseReviewCard({ ...valid, href: 'javascript:alert(1)' })).toBeNull()
    expect(parseReviewCard({ ...valid, title: '' })).toBeNull()
    expect(parseReviewCard({ ...valid, facts: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] })).toBeNull()
  })

  it('extracts a card from a get_rent_status tool result, ignoring amounts and names', () => {
    const raw = JSON.stringify({
      periodMonth: '2026-12',
      status: 'UNPAID',
      reviewLink: '/review/review-9?item=rent_credit%3Atx-2',
      candidates: [{ transactionId: 'tx-2', description: 'Acme Corp transfer', amount: '-1500.00' }],
    })
    const card = reviewCardFromToolResult(raw)
    expect(card).toEqual({
      reviewId: 'review-9',
      itemKey: 'rent_credit:tx-2',
      itemType: null,
      title: 'Review 2026-12',
      summary: 'Status UNPAID. Open the review for the full detail.',
      facts: [],
    })
    expect(reviewCardHref(card!)).toBe('/review/review-9?item=rent_credit%3Atx-2')
    expect(JSON.stringify(card)).not.toContain('Acme Corp')
    expect(JSON.stringify(card)).not.toContain('1500')
  })

  it('extracts a summary card from get_review_summary and drops non-review results', () => {
    const card = reviewCardFromToolResult(JSON.stringify({
      period: { dateFrom: '2026-12-01', dateTo: '2026-12-31' },
      reviewLink: '/review/review-3',
    }))
    expect(card?.reviewId).toBe('review-3')
    expect(card?.itemKey).toBeNull()
    expect(card?.title).toBe('Review 2026-12-01 – 2026-12-31')
    expect(reviewCardFromToolResult('not json')).toBeNull()
    expect(reviewCardFromToolResult(JSON.stringify({ error: 'No accounts found.' }))).toBeNull()
    expect(reviewCardFromToolResult(JSON.stringify({ reviewLink: 'https://evil.example/review' }))).toBeNull()
    expect(reviewCardFromToolResult(JSON.stringify({ reviewLink: '/evil' }))).toBeNull()
  })
})
