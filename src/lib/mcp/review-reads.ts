/**
 * CAP-5 to CAP-7 — Monthly Review MCP reads (SDD: composable finance MCP).
 *
 * `get_review_status`, `list_review_items` and `get_review_item` are three
 * independently callable reads over the shared review snapshot projection in
 * `domain/review-service.ts`. Each call runs only reads inside one
 * RepeatableRead transaction (15 s timeout) and records `evaluatedAt` at the
 * start of that snapshot; no transaction spans requests. Results from the
 * three tools may only be combined when they share the same `readVersion`.
 *
 * These handlers never mutate: they project explicit fields from the
 * snapshot, page through the stateless cursor helper in `./review-page`,
 * and attach app handoffs from `./review-handoff`. Missing or foreign
 * reviews/items surface as `Record not found.`; a stale decision reference
 * surfaces as `This decision changed. Call list_review_items again.`
 */

import type { z } from 'zod/v4'
import { prisma } from '@/lib/prisma'
import { DomainError } from '@/lib/domain/errors'
import { nextDecisionItem, orderedQueueItems, reviewCoverageNote, reviewNextAction } from '@/lib/domain/review-queue'
import { reviewReadSnapshot, type ReviewReadSnapshot } from '@/lib/domain/review-service'
import { FinanceInputError } from './finance-data'
import { reviewHandoff } from './review-handoff'
import { reviewPage } from './review-page'
import type { getReviewItemSchema, getReviewStatusSchema, listReviewItemsSchema } from './review-read-schemas'

type Snapshot = ReviewReadSnapshot
type SnapshotItem = Snapshot['items'][number]

function asFinanceError(cause: unknown): Error {
  if (cause instanceof FinanceInputError) return cause
  if (cause instanceof DomainError) return new FinanceInputError(cause.message)
  return cause as Error
}

/** One RepeatableRead snapshot per call, with `evaluatedAt` taken up front. */
async function withReviewSnapshot<T>(
  userId: string,
  reviewId: string,
  run: (snapshot: Snapshot) => T,
): Promise<T> {
  const evaluatedAt = new Date().toISOString()
  return prisma.$transaction(async tx => {
    const snapshot = await reviewReadSnapshot(tx, userId, reviewId, evaluatedAt)
    return run(snapshot)
  }, { isolationLevel: 'RepeatableRead', timeout: 15_000 })
}

function viewOf(snapshot: Snapshot) {
  return {
    reviewId: snapshot.reviewId,
    preparedVersion: snapshot.preparedVersion,
    readVersion: snapshot.readVersion,
    evaluatedAt: snapshot.evaluatedAt,
    truncated: snapshot.truncated,
    warning: snapshot.warning,
  }
}

function toDecision(item: SnapshotItem, reviewId: string) {
  return {
    itemType: item.itemType,
    itemKey: item.itemKey,
    itemVersion: item.itemVersion,
    label: item.label,
    reason: item.reason,
    disposition: item.disposition,
    entryCount: item.entryCount,
    totalAmount: item.totalAmount,
    currency: item.currency,
    handoff: reviewHandoff(reviewId, item.itemKey),
  }
}

function toNextDecision(item: SnapshotItem, reviewId: string) {
  return {
    itemType: item.itemType,
    itemKey: item.itemKey,
    itemVersion: item.itemVersion,
    label: item.label,
    disposition: item.disposition,
    handoff: reviewHandoff(reviewId, item.itemKey),
  }
}

export async function getReviewStatusTool(userId: string, input: z.output<typeof getReviewStatusSchema>) {
  try {
    return await withReviewSnapshot(userId, input.reviewId, snapshot => {
      const next = nextDecisionItem<SnapshotItem>(snapshot.items)
      return {
        ...viewOf(snapshot),
        periodStart: snapshot.periodStart,
        periodEnd: snapshot.periodEnd,
        periodLabel: snapshot.periodLabel,
        accounts: snapshot.accounts,
        storedStatus: snapshot.storedStatus,
        liveStatus: snapshot.liveStatus,
        lastReviewedAt: snapshot.lastReviewedAt,
        changedSinceReview: snapshot.changedSinceReview,
        decisionCounts: snapshot.decisionCounts,
        queueTotal: snapshot.queueTotal,
        coverage: snapshot.coverage,
        coverageNote: reviewCoverageNote({
          coverage: snapshot.coverage,
          intervalCoverageEnabled: snapshot.intervalCoverageEnabled,
          queueTotal: snapshot.queueTotal,
        }),
        gapCount: snapshot.gapCount,
        mismatchCount: snapshot.mismatchCount,
        totals: snapshot.totals,
        canComplete: snapshot.canComplete,
        nextAction: reviewNextAction({
          truncated: snapshot.truncated,
          intervalCoverageEnabled: snapshot.intervalCoverageEnabled,
          mismatchCount: snapshot.mismatchCount,
          gapCount: snapshot.gapCount,
          open: snapshot.decisionCounts.open,
          liveStatus: snapshot.liveStatus,
          canComplete: snapshot.canComplete,
        }),
        nextDecision: next ? toNextDecision(next, snapshot.reviewId) : null,
        handoff: reviewHandoff(snapshot.reviewId),
      }
    })
  } catch (cause) {
    throw asFinanceError(cause)
  }
}

export async function listReviewItemsTool(userId: string, input: z.output<typeof listReviewItemsSchema>) {
  const disposition = input.disposition ?? 'OPEN'
  const limit = input.limit ?? 20
  try {
    return await withReviewSnapshot(userId, input.reviewId, snapshot => {
      // Counts cover every disposition; filter to the requested disposition
      // in queue order before paging.
      const filtered = orderedQueueItems(snapshot.items).filter(item => item.disposition === disposition)
      const page = reviewPage({
        userId,
        tool: 'list_review_items',
        input: { ...input, disposition, limit },
        version: snapshot.readVersion,
        items: filtered,
      })
      return {
        ...viewOf(snapshot),
        disposition,
        decisionCounts: snapshot.decisionCounts,
        items: page.items.map(item => toDecision(item, snapshot.reviewId)),
        nextCursor: page.nextCursor,
      }
    })
  } catch (cause) {
    throw asFinanceError(cause)
  }
}

export async function getReviewItemTool(userId: string, input: z.output<typeof getReviewItemSchema>) {
  const limit = input.limit ?? 25
  try {
    return await withReviewSnapshot(userId, input.reviewId, snapshot => {
      const item = snapshot.items.find(
        candidate => candidate.itemType === input.itemType && candidate.itemKey === input.itemKey,
      )
      if (!item) throw new FinanceInputError('Record not found.')
      if (item.itemVersion !== input.itemVersion) {
        throw new FinanceInputError('This decision changed. Call list_review_items again.')
      }
      // Preserve record order (date, then ID); the decision's entry count and
      // signed total always describe the whole group, never this page.
      const rows = [...item.rows].sort(
        (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id),
      )
      const page = reviewPage({
        userId,
        tool: 'get_review_item',
        input: { ...input, limit },
        version: snapshot.readVersion,
        items: rows,
      })
      return {
        ...viewOf(snapshot),
        item: toDecision(item, snapshot.reviewId),
        rows: page.items,
        nextCursor: page.nextCursor,
      }
    })
  } catch (cause) {
    throw asFinanceError(cause)
  }
}
