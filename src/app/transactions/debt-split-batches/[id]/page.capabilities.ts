import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/transactions/debt-split-batches/[id]',
  title: 'Debt payment split review',
  purpose: 'Review the exact principal/interest split lines proposed for debt payments, then approve and apply them together or discard the proposal in Backoffice.',
  jobsToBeDone: ['Compare proposed principal and interest lines for every matched payment', 'Approve and apply the entire proposal or discard it', 'Check proposal status and view the receipt'],
  deepLinks: {},
  reads: ['DebtSplitBatch', 'Transaction', 'TransactionSplit', 'Debt', 'DebtPaymentRule'],
  writes: ['DebtSplitBatch', 'Transaction', 'TransactionSplit'],
  relatedRoutes: ['/transactions', '/financial-statements'],
}
