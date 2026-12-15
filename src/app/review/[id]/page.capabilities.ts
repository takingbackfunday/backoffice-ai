import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/review/[id]',
  title: 'Review bank entries',
  purpose: 'Compare imported evidence, preview owner decisions, check receipts and finish or defer open items.',
  jobsToBeDone: ['Check observed dates and gaps', 'Confirm an assignment or a category group', 'Compare a rent credit with a refundable deposit', 'Correct a receipt'],
  deepLinks: { receipts: '#receipts', coverage: '#coverage' },
  reads: ['FinancialReview', 'Transaction', 'TransactionSplit', 'Account', 'Invoice', 'Lease', 'ReviewReceipt'],
  writes: ['FinancialReview', 'ReviewItemState', 'ReviewReceipt', 'InvoicePayment', 'SecurityDepositEvent', 'Transaction'],
  relatedRoutes: ['/review', '/transactions', '/upload'],
}
