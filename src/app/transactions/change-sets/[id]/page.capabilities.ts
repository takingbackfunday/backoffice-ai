import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/transactions/change-sets/[id]',
  title: 'Ledger change set',
  purpose: 'Review the exact category and project edits in an owner-scoped ledger proposal, then approve it or discard it in Backoffice.',
  jobsToBeDone: ['Compare before and after values for every changed transaction', 'Approve and apply the entire proposal or discard it', 'Check proposal status and view the receipt'],
  deepLinks: {},
  reads: ['LedgerChangeSet', 'Transaction', 'Category', 'Project'],
  writes: ['LedgerChangeSet', 'Transaction'],
  relatedRoutes: ['/transactions'],
}
