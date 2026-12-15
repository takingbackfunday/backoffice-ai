import { expect, it } from 'vitest'
import { monthRange, reviewMarkdownLink, reviewPath } from './review-links'

it('builds read-only review deep links and falls back to the start form', () => {
  expect(reviewPath('rv/1', 'rent_credit:tx-1')).toBe('/review/rv%2F1?item=rent_credit%3Atx-1')
  expect(reviewPath('rv-1')).toBe('/review/rv-1')
  expect(reviewPath(null, 'rent_credit:tx-1')).toBe('/review?start=1')
  expect(reviewMarkdownLink('Review Oak Street · Apartment 2 credit', 'rv-1', 'rent_credit:tx-1'))
    .toBe('[Review Oak Street · Apartment 2 credit](/review/rv-1?item=rent_credit%3Atx-1)')
  expect(reviewMarkdownLink('bad [label]\nnext', null)).toBe('[bad label next](/review?start=1)')
  expect(monthRange('2026-12')).toEqual({ start: '2026-12-01', end: '2026-12-31' })
  expect(monthRange('2028-02')).toEqual({ start: '2028-02-01', end: '2028-02-29' })
})
