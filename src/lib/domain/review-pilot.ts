import { missing } from './errors'

export function reviewPilotEnabled() {
  return process.env.REVIEW_PILOT_ENABLED === '1'
}

export function requireReviewPilot() {
  if (!reviewPilotEnabled()) throw missing()
}
