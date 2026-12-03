import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/financial-statements',
  title: 'Financial statements',
  purpose: 'List interim financial statement sets (lender package) and create a new year-to-date set for one entity.',
  jobsToBeDone: [
    'Create a year-to-date income statement and balance sheet set for a lender',
    'Find an existing statement set and its issued revision',
  ],
  deepLinks: {},
  reads: ['FinancialStatementSet', 'FinancialStatementSnapshot', 'Account', 'Project'],
  writes: ['FinancialStatementSet'],
  relatedRoutes: ['/transactions', '/bank-accounts', '/portfolio'],
}
