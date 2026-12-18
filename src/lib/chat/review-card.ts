import { z } from 'zod'
import { reviewPath } from '@/lib/domain/review-links'

/**
 * Stage C C6 · Rich chat cards (HA-U7, T23).
 *
 * The verifier lives here so both the server (Omni) and the client (chat)
 * validate the same shape. A card is never rendered from raw tool JSON:
 * only a payload passing `ReviewCardPayloadSchema` reaches the DOM, and
 * the href is always rebuilt from `reviewId`/`itemKey` via `reviewPath` —
 * never from a `reviewLink` string in tool output (which could carry an
 * external or `javascript:` target).
 */

export const ReviewCardPayloadSchema = z.object({
  reviewId: z.string().min(1).max(200),
  itemKey: z.string().min(1).max(200).nullable(),
  itemType: z.enum(['CATEGORY_GROUP', 'RENT_CREDIT_EXCEPTION', 'OUTLIER_TX', 'OVERLAP_AMBIGUOUS', 'UNDECIDED_ASSIGNMENT']).nullable(),
  title: z.string().min(1).max(120),
  summary: z.string().min(1).max(500),
  facts: z.array(z.string().min(1).max(120)).max(6),
}).strict()

export type ReviewCardPayload = z.infer<typeof ReviewCardPayloadSchema>

/** Validate an unknown value into a card payload. Never throws. */
export function parseReviewCard(raw: unknown): ReviewCardPayload | null {
  const parsed = ReviewCardPayloadSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

/** Deep link into the attended review surface. Rebuilt, never trusted. */
export function reviewCardHref(card: ReviewCardPayload): string {
  return reviewPath(card.reviewId, card.itemKey ?? undefined)
}

function short(value: unknown, max = 120): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.replace(/[\r\n<>]/g, ' ').replace(/\s+/g, ' ').trim()
  return trimmed ? trimmed.slice(0, max) : null
}

/**
 * Build a validated card from an Omni tool-result JSON string.
 *
 * Only `get_review_summary` (finance) and `get_rent_status` (property)
 * results carry `reviewLink`; anything else yields null. Title/summary use
 * only explicit tool-result fields (`period`, `periodMonth`, `status`) —
 * no inference from names, payees or amounts.
 */
export function reviewCardFromToolResult(raw: string): ReviewCardPayload | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  const reviewLink = typeof record.reviewLink === 'string' ? record.reviewLink : null
  if (!reviewLink || !reviewLink.startsWith('/review')) return null

  let reviewId: string | null = null
  let itemKey: string | null = null
  try {
    const url = new URL(reviewLink, 'http://internal')
    if (!url.pathname.startsWith('/review/')) return null
    const segments = url.pathname.split('/').filter(Boolean)
    // segments: ['review', '<id>']
    if (segments.length !== 2) return null
    reviewId = decodeURIComponent(segments[1])
    itemKey = url.searchParams.get('item')
  } catch {
    return null
  }
  if (!reviewId || reviewId.length > 200) return null

  const period = record.period && typeof record.period === 'object' && !Array.isArray(record.period)
    ? record.period as Record<string, unknown>
    : null
  const periodLabel = short(record.periodMonth) ?? short(period?.dateFrom) ?? null
  const periodSuffix = period && periodLabel && short((period as Record<string, unknown>).dateTo)
    ? ` ${short(period.dateFrom)} – ${short(period.dateTo)}`
    : periodLabel ? ` ${periodLabel}` : ''
  const status = short(record.status, 40)

  const title = `Review${periodSuffix || ' summary'}`.slice(0, 120)
  const summary = status
    ? `Status ${status}. Open the review for the full detail.`
    : 'Open the review for the full detail.'

  return parseReviewCard({
    reviewId,
    itemKey,
    itemType: null,
    title,
    summary: summary.slice(0, 500),
    facts: [],
  })
}
