import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/tax-close',
  title: 'Rental tax close',
  purpose: 'List tax-year closes and start a new rental close. Each close tracks reconciliation, splits, and the frozen handoff for one tax year.',
  jobsToBeDone: [
    'Start a tax-year close for a property or set of accounts',
    'Find the close for a tax year',
  ],
  deepLinks: {},
  reads: ['TaxClose', 'Account', 'Project'],
  writes: ['TaxClose', 'StatementPeriod'],
  relatedRoutes: ['/portfolio', '/transactions', '/bank-accounts'],
}
