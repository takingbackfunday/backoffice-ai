import type { PrismaClient } from '@/generated/prisma/client'

type ReviewReader = Pick<PrismaClient, 'financialReview'>

/** Read-only path into the attended review surface. Never widens review scope. */
export function reviewPath(reviewId: string | null | undefined, itemKey?: string | null) {
  if (!reviewId) return '/review?start=1'
  const base = `/review/${encodeURIComponent(reviewId)}`
  return itemKey ? `${base}?item=${encodeURIComponent(itemKey)}` : base
}

function safeLabel(label: string) {
  return label.replace(/[[\]\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Review'
}

export function reviewMarkdownLink(label: string, reviewId: string | null | undefined, itemKey?: string | null) {
  return `[${safeLabel(label)}](${reviewPath(reviewId, itemKey)})`
}

export function monthRange(periodMonth: string) {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(periodMonth)
  if (!match) throw new Error('periodMonth must be YYYY-MM')
  const year = Number(match[1]), month = Number(match[2])
  const start = new Date(Date.UTC(year, month - 1, 1))
  const end = new Date(Date.UTC(year, month, 0))
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) }
}

/** Most recently updated review overlapping the period, whatever its stored status. */
export function activeReviewForMonth(db: ReviewReader, userId: string, periodMonth: string) {
  const { start, end } = monthRange(periodMonth)
  return db.financialReview.findFirst({
    where: { userId, periodStart: { lte: new Date(end) }, periodEnd: { gte: new Date(start) } },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], select: { id: true },
  })
}

export function activeReviewForRange(db: ReviewReader, userId: string, dateFrom: string, dateTo: string) {
  return db.financialReview.findFirst({
    where: { userId, periodStart: { lte: new Date(dateTo) }, periodEnd: { gte: new Date(dateFrom) } },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], select: { id: true },
  })
}
