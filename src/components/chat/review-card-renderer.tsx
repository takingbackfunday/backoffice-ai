'use client'

import Link from 'next/link'
import { parseReviewCard, reviewCardHref, type ReviewCardPayload } from '@/lib/chat/review-card'

interface RendererProps {
  /** Unknown card data (e.g. SSE payload). Invalid data renders nothing. */
  card: unknown
  /** False while the stream is still running or interrupted (T23 degraded). */
  complete: boolean
  /** Optional extra CSS class for embedding in the chat column. */
  className?: string
}

/**
 * Stage C C6 · Rich chat card renderer (HA-U7, T23).
 *
 * Read-only preview card for a `/review` item. Renders only validated
 * payloads; the deep link is rebuilt via `reviewCardHref` (never from raw
 * tool JSON). When `complete` is false (stream running or interrupted),
 * the card degrades cleanly to text + link — no facts list, no card
 * chrome — so partial data never looks authoritative. No voice input
 * (Stage D ban).
 */
export function ReviewCardRenderer({ card, complete, className }: RendererProps) {
  const parsed: ReviewCardPayload | null = parseReviewCard(card)
  if (!parsed) return null

  const href = reviewCardHref(parsed)

  if (!complete) {
    return (
      <div
        data-review-card
        data-state="degraded"
        className={`min-w-0 rounded-lg border bg-white px-3 py-2 ${className ?? ''}`}
      >
        <p className="text-sm">{parsed.title} — {parsed.summary}</p>
        <Link
          href={href}
          className="mt-1 inline-flex min-h-[44px] items-center text-sm font-medium text-[#3C3489] underline underline-offset-2"
        >
          Open in Review
        </Link>
      </div>
    )
  }

  return (
    <article
      data-review-card
      data-state="complete"
      aria-label={parsed.title}
      className={`min-w-0 rounded-lg border bg-white px-3 py-3 ${className ?? ''}`}
    >
      <p className="text-sm font-medium">{parsed.title}</p>
      <p className="mt-1 text-sm text-muted-foreground">{parsed.summary}</p>
      {parsed.facts.length > 0 && (
        <ul className="mt-2 space-y-1">
          {parsed.facts.map((fact, i) => (
            <li key={i} className="text-sm text-muted-foreground">• {fact}</li>
          ))}
        </ul>
      )}
      <div className="mt-2">
        <Link
          href={href}
          className="inline-flex min-h-[44px] items-center rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted"
        >
          Open in Review
        </Link>
      </div>
    </article>
  )
}
