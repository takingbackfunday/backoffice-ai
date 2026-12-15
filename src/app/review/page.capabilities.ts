import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/review',
  title: 'Review',
  purpose: 'Select the bank accounts and dates for a financial review or resume a saved review.',
  jobsToBeDone: ['Choose a period and accounts', 'Resume a review on another device'],
  deepLinks: { start: '?start=1' },
  reads: ['Account', 'FinancialReview'],
  writes: ['FinancialReview'],
  relatedRoutes: ['/upload', '/review/[id]'],
}
