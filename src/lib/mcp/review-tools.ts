/**
 * Stage C C7 — External MCP review parity (HA-M7, T22).
 *
 * Read-only handoff of the shared review domain to external MCP clients:
 * `list_reviews`, `get_review`, `get_observed_coverage` and
 * `get_review_receipts` call `review-service.ts` / `observed-coverage.ts`
 * directly (no hand-rolled Prisma math, no LLM). Every tool is owner-scoped
 * by `userId` from the OAuth token; a missing or foreign review/account
 * returns `Record not found.` Review writes (create/patch/dispatch) stay
 * app-only — these tools never mutate the ledger or a review.
 *
 * Gated by `MCP_REVIEW_HANDOFF_ENABLED=1` (registration only; the domain
 * functions themselves stay app-callable). Read-only first: no write tool
 * is registered here.
 */

import { z } from 'zod/v4'
import { prisma } from '@/lib/prisma'
import { DomainError } from '@/lib/domain/errors'
import { coverageEvidence } from '@/lib/domain/coverage-tier'
import { getObservedCoverage } from '@/lib/domain/observed-coverage'
import { listReviews, previewScope, reviewDetail } from '@/lib/domain/review-service'
import { reviewScope } from '@/lib/domain/scope'
import { FinanceInputError, id, paged, pagination } from './finance-data'

export function mcpReviewHandoffEnabled() {
  return process.env.MCP_REVIEW_HANDOFF_ENABLED === '1'
}

const isoDate = z.iso.date()

/** Empty input: the caller's owned reviews plus suggested next scope. */
export const listReviewsSchema = z.strictObject({})

/** `reviewId` is the canonical name; `id` is accepted as an alias. */
export const getReviewSchema = z.union([
  z.strictObject({ reviewId: id, id: id.optional() }),
  z.strictObject({ id: id, reviewId: id.optional() }),
])

/**
 * Coverage for an explicit account/date scope, or for the scope of one
 * owned review. Explicit scope keeps the tool composable (any owned
 * accounts and inclusive ISO days, at most 366 days); review-derived scope
 * is authoritative and never widened from caller hints.
 */
export const getObservedCoverageSchema = z.strictObject({
  accountIds: z.array(id).min(1).max(50).optional(),
  periodStart: isoDate.optional(),
  periodEnd: isoDate.optional(),
  reviewId: id.optional(),
  id: id.optional(),
})

export const getReviewReceiptsSchema = z.strictObject({
  reviewId: id.optional(),
  id: id.optional(),
  ...pagination,
})

function resolveReviewId(input: { reviewId?: string; id?: string }): string {
  const reviewId = input.reviewId ?? input.id
  if (!reviewId) throw new FinanceInputError('Record not found.')
  return reviewId
}

function asFinanceError(cause: unknown): Error {
  if (cause instanceof DomainError) return new FinanceInputError(cause.message)
  return cause as Error
}

function serializeReviewRow(review: {
  id: string
  periodStart: string | Date
  periodEnd: string | Date
  periodLabel: string
  accountIds: string[]
  status: string
  completedAt: Date | null
  updatedAt: Date
}) {
  const day = (value: string | Date) => (typeof value === 'string' ? value : value.toISOString().slice(0, 10))
  const completedAt = review.completedAt instanceof Date ? review.completedAt.toISOString() : review.completedAt
  return {
    id: review.id,
    periodStart: day(review.periodStart),
    periodEnd: day(review.periodEnd),
    periodLabel: review.periodLabel,
    accountIds: review.accountIds,
    status: review.status,
    completedAt,
    lastReviewedAt: completedAt,
    updatedAt: review.updatedAt instanceof Date ? review.updatedAt.toISOString() : review.updatedAt,
  }
}

export async function listReviewsTool(userId: string, _input: z.output<typeof listReviewsSchema>) {
  void _input
  try {
    const result = await listReviews(prisma, userId)
    const preview = await previewScope(prisma, userId, result.suggested)
    const rawAccounts = await prisma.account.findMany({ where: { userId }, select: { id: true, name: true } })
    const rawName = new Map(rawAccounts.map(a => [a.id, a.name]))
    return {
      accounts: result.accounts.map(({ id, name, currency }) => ({ id, name: rawName.get(id) ?? name, currency })),
      reviews: result.reviews.map(serializeReviewRow),
      suggested: { ...result.suggested,
        accountIds: preview.accounts.filter(a => a.suggested).map(a => a.id) },
      statusNote: 'status is as of lastReviewedAt; call get_review for current status.',
    }
  } catch (cause) {
    throw asFinanceError(cause)
  }
}

export async function getReviewTool(userId: string, input: z.output<typeof getReviewSchema>) {
  const reviewId = resolveReviewId(input)
  try {
    const detail = await reviewDetail(prisma, userId, reviewId)
    // `reviewDetail` already projects the scope and omits the raw Prisma row
    // and raw bank rows, so the MCP boundary carries only JSON-safe,
    // owner-visible state. `replaceDatesWithIsoStrings` in finance-tools
    // remains the backstop for any stray Date.
    // F4: `sourceChecks` is owner-UI only — explicitly strip it (and with
    // it any source-only memo text) so no bank-check data leaks into MCP.
    const { sourceChecks: _sourceChecks, ...rest } = detail
    void _sourceChecks
    return {
      ...rest,
      reviewPath: `/review/${reviewId}`,
    }
  } catch (cause) {
    throw asFinanceError(cause)
  }
}

export async function getObservedCoverageTool(userId: string, input: z.output<typeof getObservedCoverageSchema>) {
  try {
    let scope: { accountIds: string[]; periodStart: string; periodEnd: string }
    if (input.reviewId || input.id) {
      const reviewId = resolveReviewId(input)
      const { scope: owned } = await reviewScope(prisma, userId, reviewId)
      scope = { accountIds: owned.accountIds, periodStart: owned.periodStart, periodEnd: owned.periodEnd }
    } else {
      if (!input.accountIds || !input.periodStart || !input.periodEnd) {
        throw new FinanceInputError('Provide either reviewId or accountIds with periodStart and periodEnd.')
      }
      if (input.periodEnd < input.periodStart) {
        throw new FinanceInputError('periodStart must be on or before periodEnd.')
      }
      if ((Date.parse(`${input.periodEnd}T00:00:00Z`) - Date.parse(`${input.periodStart}T00:00:00Z`)) / 86_400_000 + 1 > 366) {
        throw new FinanceInputError('The date range must be at most 366 days.')
      }
      const distinct = [...new Set(input.accountIds)]
      if (distinct.length !== input.accountIds.length) {
        throw new FinanceInputError('Duplicate account IDs are not allowed.')
      }
      scope = { accountIds: distinct, periodStart: input.periodStart, periodEnd: input.periodEnd }
    }
    const coverage = (await getObservedCoverage(prisma, userId, scope)).map(row => ({ ...row, evidence: coverageEvidence(row) }))
    return {
      periodStart: scope.periodStart,
      periodEnd: scope.periodEnd,
      accountIds: scope.accountIds,
      items: coverage,
      coverage,
    }
  } catch (cause) {
    throw asFinanceError(cause)
  }
}

export async function getReviewReceiptsTool(userId: string, input: z.output<typeof getReviewReceiptsSchema>) {
  const reviewId = resolveReviewId(input)
  try {
    const review = await prisma.financialReview.findFirst({ where: { id: reviewId, userId }, select: { id: true } })
    if (!review) throw new FinanceInputError('Record not found.')
    const result = await paged(input, window => prisma.reviewReceipt.findMany({
      where: { userId, reviewId },
      select: {
        id: true, actionType: true, summary: true, targetIds: true, createdAt: true,
        beforeState: true, afterState: true, reversesReceiptId: true,
        reversedByReceipt: { select: { id: true } }, idempotencyKey: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...window,
    }))
    const items = result.items.map(receipt => ({
      ...receipt,
      createdAt: receipt.createdAt instanceof Date ? receipt.createdAt.toISOString() : receipt.createdAt,
    }))
    return { ...result, items, receipts: items, reviewId }
  } catch (cause) {
    throw asFinanceError(cause)
  }
}
