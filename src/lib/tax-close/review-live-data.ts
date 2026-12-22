import { assessTaxClose } from './report'
import { countCloseSnapshots, TaxCloseServiceError } from './service'
import { deriveLiveReview, type LiveReview, type LiveReviewInput } from './review-live'
import type { ReviewStage } from './review-progress'

/**
 * Loads the live per-stage blockers for one owned close and guards stage
 * sign-off. The saved checklist records human review; this module records what
 * the live books still require, so a stage cannot be marked reviewed while its
 * live blocker still stands. Shared by the MCP `set_close_review_stage` tool and
 * the app's review route.
 */

type TaxCloseAssessment = Awaited<ReturnType<typeof assessTaxClose>>

/** Live-review inputs shared by the workflow view and the stage sign-off guard. */
export function liveReviewInput(assessment: TaxCloseAssessment, snapshotCount: number): LiveReviewInput {
  const { report, nextActions, movementReview } = assessment
  return {
    nextActions,
    unresolvedItems: report.unresolvedItems,
    periods: report.reconciliation.periods,
    proposedMovementCount: movementReview.proposedCount,
    depositCount: report.depositUnsubstantiatedCount ?? 0,
    snapshotCount,
  }
}

/** Derive the live per-stage blockers for one owned close from the current books. */
export async function loadLiveReview(userId: string, closeId: string): Promise<LiveReview> {
  const [assessment, snapshotCount] = await Promise.all([
    assessTaxClose(userId, closeId),
    countCloseSnapshots(userId, closeId),
  ])
  return deriveLiveReview(liveReviewInput(assessment, snapshotCount))
}

/**
 * Refuse to mark a stage reviewed while the live books still report a blocker
 * for it. Throws a 409 with `code: 'live_blockers'` listing the stage's
 * blockers; the app maps that code so a live-blocker refusal is never mistaken
 * for a stale-revision conflict.
 */
export function assertStageHasNoLiveBlockers(live: LiveReview, stage: ReviewStage): void {
  const target = live.stages.find(row => row.stage === stage)
  if (target && target.pending > 0) {
    throw new TaxCloseServiceError(
      `Stage has ${target.pending} live blocker(s); resolve them before marking it reviewed. ${target.blockers.join(' ')}`.trim(),
      409,
      'live_blockers',
    )
  }
}
