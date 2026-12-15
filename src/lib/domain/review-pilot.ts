import { missing } from './errors'

/**
 * Financial review is available to all owners. Set REVIEW_PILOT_ENABLED=0 as an
 * emergency kill switch. Pagination + the undecided-assignment guard ship with
 * the global enablement so large ledgers and pre-Stage-B accounts are safe.
 */
export function reviewPilotEnabled() {
  return process.env.REVIEW_PILOT_ENABLED !== '0'
}

export function requireReviewPilot() {
  if (!reviewPilotEnabled()) throw missing()
}
