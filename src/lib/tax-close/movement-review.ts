import type { Prisma } from '@/generated/prisma/client'
import type { EnrichedProposedMatch } from './service'
import { hashCanonical } from './snapshot'
import { centsFromDecimal } from './types'

export const REVIEW_WINDOW_DAYS = 5

// This fingerprint detects changes to the evidence the owner saw. It never
// authorizes a write: the server re-derives the pair under the writer's locks.
export function movementReviewHash(closeId: string, revision: string, match: EnrichedProposedMatch) {
  return hashCanonical(['movement-review-v1', closeId, revision, REVIEW_WINDOW_DAYS, match])
}

/** An existing manual exclusion can already cover an exact transfer. Never
 * overwrite an allocation, accept stale derived lines or hide a competing use. */
export async function allocationConflicts(
  db: Prisma.TransactionClient, userId: string, closeId: string, matches: EnrichedProposedMatch[],
) {
  const legs = new Map(matches.flatMap(match =>
    [match.fromLeg, match.toLeg].map(leg => [leg.transactionId, leg] as const)))
  const ids = [...legs.keys()]
  const seen = new Set<string>()
  const conflicts = new Set<string>()
  for (let start = 0; start < ids.length; start += 4000) {
    const sets = await db.allocationSet.findMany({
      where: { userId, closeId, isActive: true, transactionId: { in: ids.slice(start, start + 4000) } },
      select: {
        transactionId: true, currency: true, sourceAmount: true, batchId: true,
        derivedCategoryId: true, derivedProjectId: true, sourceSplitRevision: true,
        lines: { select: { userId: true, amount: true, treatment: true, splitId: true } },
      },
    })
    for (const set of sets) {
      const id = set.transactionId
      const leg = legs.get(id)!
      if (seen.has(id) || set.batchId || set.derivedCategoryId || set.derivedProjectId || set.sourceSplitRevision != null ||
          set.currency !== leg.currency || centsFromDecimal(set.sourceAmount) !== leg.amountCents ||
          set.lines.some(line => line.userId !== userId || line.splitId != null || line.treatment !== 'EXCLUDED') ||
          set.lines.reduce((sum, line) => sum + centsFromDecimal(line.amount), 0) !== leg.amountCents) {
        conflicts.add(id)
      }
      seen.add(id)
    }
  }
  return conflicts
}
