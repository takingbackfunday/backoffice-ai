import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/transactions/property-changes/[id]',
  title: 'Property change',
  purpose: 'Review one exact transaction property move in Backoffice, then approve it or discard it. Approving changes only that transaction project and never runs invoice matching.',
  jobsToBeDone: ['Compare before and after project for the one transaction', 'Approve and apply the single move or discard it', 'Check status and view the receipt'],
  deepLinks: {},
  reads: ['PropertyChangeIntent', 'Transaction', 'Project', 'TaxClose', 'AllocationSet'],
  writes: ['PropertyChangeIntent', 'Transaction'],
  relatedRoutes: ['/transactions'],
}
