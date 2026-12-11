import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/tax',
  title: 'Tax Hub',
  purpose: 'Track overall tax-year progress across intake, tax close, 1099 readiness, and financial statements; browse and download documents per step; manage app-only vendor TINs and period locks.',
  jobsToBeDone: [
    'See tax-year progress across intake, statement verification, close review, 1099 readiness, and financial statements',
    'Browse and download bank statements, imports, bills, receipts, and vendor W-9s grouped by tax step',
    'Download frozen tax-close workbooks, issued financial statements, and the 1099 CSV',
    'Enter or update a vendor TIN and 1099 tax profile in the app',
    'Check or change the bookkeeping period lock in the app',
  ],
  deepLinks: {
    'period-lock': '#period-lock',
    documents: '#tax-documents',
    'vendor-tins': '#vendor-tins',
  },
  reads: ['TaxIntakeProfile', 'TaxClose', 'TaxCloseReviewProgress', 'StatementPeriod', 'CloseSnapshot', 'FinancialStatementSet', 'FinancialStatementSnapshot', 'Vendor', 'VendorDocument', 'Bill', 'Receipt', 'ImportBatch', 'PeriodLock'],
  writes: ['Vendor', 'PeriodLock', 'PeriodLockEvent'],
  relatedRoutes: ['/tax-close', '/tax-1099', '/financial-statements', '/vendors', '/receipts'],
}
