import { expect, it, vi } from 'vitest'
import { activeReviewForMonth, activeReviewForRange, monthRange, reviewMarkdownLink, reviewPath } from './review-links'
import type { PrismaClient } from '@/generated/prisma/client'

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

it('finds the most recently updated matching review regardless of stored status', async () => {
  const findFirst = vi.fn(async () => ({ id: 'rev-finished' }))
  const db = { financialReview: { findFirst } } as unknown as Pick<PrismaClient, 'financialReview'>
  expect(await activeReviewForMonth(db, 'user-1', '2026-12')).toEqual({ id: 'rev-finished' })
  expect(findFirst).toHaveBeenCalledWith({
    where: { userId: 'user-1', periodStart: { lte: new Date('2026-12-31') }, periodEnd: { gte: new Date('2026-12-01') } },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], select: { id: true },
  })
  expect(await activeReviewForRange(db, 'user-1', '2026-11-15', '2026-12-15')).toEqual({ id: 'rev-finished' })
  expect(findFirst).toHaveBeenLastCalledWith({
    where: { userId: 'user-1', periodStart: { lte: new Date('2026-12-15') }, periodEnd: { gte: new Date('2026-11-15') } },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], select: { id: true },
  })
})
