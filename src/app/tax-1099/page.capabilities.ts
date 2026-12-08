import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/tax-1099',
  title: 'Tax 1099 Readiness',
  purpose: 'Review 1099-NEC candidates by vendor for a tax year: totals, readiness statuses, and excluded card/network payments.',
  jobsToBeDone: [
    'Review potentially reportable vendor totals for a tax year',
    'Find vendors missing W-9, TIN, mailing address, or classification',
    'Find unlinked payees at/above the reporting threshold',
    'Download the readiness CSV for the preparer',
  ],
  deepLinks: {},
  reads: ['Transaction', 'TransactionSplit', 'Vendor', 'Payee', 'Bill', 'Category', 'Account'],
  writes: [],
  relatedRoutes: ['/tax-close', '/vendors', '/payees'],
}
