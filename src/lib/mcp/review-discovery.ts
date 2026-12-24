/**
 * CAP-4 scoped `list_reviews` discovery.
 *
 * `{}` keeps the legacy response exactly. A validated date pair runs one
 * RepeatableRead snapshot, pages only the saved review headers that overlap
 * the requested range, and adds per-account suggestion evidence without
 * evaluating any saved review live or creating/selecting a review.
 */

import { z } from 'zod/v4'
import { DomainError } from '@/lib/domain/errors'
import { generatedPeriodLabel } from '@/lib/domain/period-label'
import { fingerprint } from '@/lib/domain/scope'
import { previewScope, reviewAccountLabels } from '@/lib/domain/review-service'
import { prisma } from '@/lib/prisma'
import { FinanceInputError } from './finance-data'
import { listReviewsTool } from './review-tools'
import { reviewHandoff } from './review-handoff'
import { reviewPage } from './review-page'
import type { scopedListReviewsSchema } from './review-read-schemas'

const DEFAULT_LIMIT = 20
const MAX_RANGE_DAYS = 366

type ScopedInput = {
  periodStart?: string
  periodEnd?: string
  cursor?: string
  limit?: number
}

const dayOf = (value: string | Date) => (typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10))
const isoOf = (value: Date | string | null | undefined) => {
  if (!value) return null
  return typeof value === 'string' ? value : value.toISOString()
}

function parseDay(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const date = new Date(`${value}T00:00:00Z`)
  if (
    Number.isNaN(date.getTime()) ||
    date.getUTCFullYear() !== Number(match[1]) ||
    date.getUTCMonth() + 1 !== Number(match[2]) ||
    date.getUTCDate() !== Number(match[3])
  ) return null
  return date
}

function byNameThenId(a: { name: string; id: string }, b: { name: string; id: string }) {
  return a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
}

export async function scopedListReviewsTool(
  userId: string,
  input: z.output<typeof scopedListReviewsSchema>,
) {
  const { periodStart, periodEnd, cursor, limit } = (input ?? {}) as ScopedInput

  if (!periodStart && !periodEnd && !cursor && limit === undefined) {
    return listReviewsTool(userId, {})
  }

  try {
    if (!periodStart || !periodEnd) {
      throw new FinanceInputError('Provide periodStart and periodEnd together.')
    }
    const start = parseDay(periodStart)
    const end = parseDay(periodEnd)
    if (!start || !end) throw new FinanceInputError('Select a valid date range.')
    if (end < start) throw new FinanceInputError('periodEnd must be on or after periodStart.')
    if ((end.getTime() - start.getTime()) / 86_400_000 + 1 > MAX_RANGE_DAYS) {
      throw new FinanceInputError('The date range must be at most 366 days.')
    }
    const pageLimit = limit ?? DEFAULT_LIMIT
    if (!Number.isInteger(pageLimit) || pageLimit < 1 || pageLimit > 50) {
      throw new FinanceInputError('limit must be between 1 and 50.')
    }

    const evaluatedAt = new Date().toISOString()
    return await prisma.$transaction(async tx => {
      const accountRows = await tx.account.findMany({
        where: { userId },
        select: {
          id: true, name: true, currency: true, type: true, archivedAt: true,
          institution: { select: { name: true } },
        },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      })
      const labels = reviewAccountLabels(accountRows.map(account => ({
        id: account.id,
        name: account.name,
        currency: account.currency,
        type: account.type,
        institution: account.institution.name,
        archived: account.archivedAt != null,
      })))
      const ownedAccountIds = new Set(accountRows.map(account => account.id))

      const preview = await previewScope(tx, userId, { periodStart, periodEnd }, true)
      const previewById = new Map(preview.accounts.map(account => [account.id, account]))
      const accounts = accountRows.map(account => {
        const suggestion = previewById.get(account.id)
        return {
          id: account.id,
          name: account.name,
          label: labels.get(account.id) ?? account.name,
          currency: account.currency,
          archived: account.archivedAt != null,
          rowCount: suggestion?.rowCount ?? 0,
          previous: suggestion?.previous ?? false,
          suggested: suggestion?.suggested ?? false,
        }
      }).sort(byNameThenId)

      const reviewRows = await tx.financialReview.findMany({
        where: {
          userId,
          periodStart: { lte: new Date(periodEnd) },
          periodEnd: { gte: new Date(periodStart) },
        },
        select: {
          id: true, periodStart: true, periodEnd: true, periodLabel: true,
          accountIds: true, status: true, completedAt: true, updatedAt: true,
        },
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      })
      const reviews = reviewRows
        .filter(review => review.accountIds.every(accountId => ownedAccountIds.has(accountId)))
        .map(review => {
          const reviewStart = dayOf(review.periodStart)
          const reviewEnd = dayOf(review.periodEnd)
          const completedAt = isoOf(review.completedAt)
          return {
            id: review.id,
            periodStart: reviewStart,
            periodEnd: reviewEnd,
            periodLabel: review.periodLabel,
            accountIds: [...review.accountIds],
            status: review.status,
            storedStatus: review.status,
            statusSource: 'stored' as const,
            overlap: reviewStart === periodStart && reviewEnd === periodEnd ? 'exact' as const : 'partial' as const,
            completedAt,
            lastReviewedAt: completedAt,
            updatedAt: isoOf(review.updatedAt),
            handoff: reviewHandoff(review.id),
          }
        })

      const suggested = {
        periodStart,
        periodEnd,
        periodLabel: generatedPeriodLabel(periodStart, periodEnd),
        accountIds: accounts.filter(account => account.suggested).map(account => account.id),
      }
      const startHandoff = reviewHandoff()
      // Digest the full ordered scoped view (headers, labels, counts,
      // previous/suggested and handoff availability); never evaluatedAt.
      const version = fingerprint({
        tool: 'list_reviews',
        periodStart,
        periodEnd,
        accounts,
        reviews,
        suggested,
        startHandoff,
      })
      const pageInput = {
        periodStart,
        periodEnd,
        ...(cursor !== undefined ? { cursor } : {}),
        limit: pageLimit,
      }
      const page = reviewPage({
        userId,
        tool: 'list_reviews',
        input: pageInput,
        version,
        items: reviews,
      })

      return {
        accounts,
        reviews: page.items,
        suggested,
        statusNote: 'status is as of lastReviewedAt; check get_review_status for live completion.',
        discovery: {
          evaluatedAt,
          matchCount: reviews.length,
          nextCursor: page.nextCursor,
          startHandoff,
        },
      }
    }, { isolationLevel: 'RepeatableRead', timeout: 15_000 })
  } catch (cause) {
    if (cause instanceof DomainError) throw new FinanceInputError(cause.message)
    throw cause
  }
}
