import { reviewPilotEnabled } from '@/lib/domain/review-pilot'
import { reviewPath } from '@/lib/domain/review-links'
import { withAppUrl } from './app-url'

export function reviewHandoff(reviewId?: string, itemKey?: string) {
  if (!reviewPilotEnabled()) return { available: false as const, reason: 'Monthly Review is disabled in Backoffice.' }
  const path = reviewPath(reviewId, itemKey)
  const appUrl = withAppUrl(path)
  return { available: true as const, reviewPath: path, ...(appUrl ? { appUrl } : {}) }
}
