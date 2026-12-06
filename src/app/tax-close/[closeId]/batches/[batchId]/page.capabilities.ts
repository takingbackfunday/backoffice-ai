import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/tax-close/[closeId]/batches/[batchId]',
  title: 'Tax-close allocation batch review',
  purpose: 'Review a saved proposal for routine allocations and resolve it in the signed-in app.',
  jobsToBeDone: ['Review treatments, filing owners, signed offsets, and exceptions', 'Apply, discard, or revert an allocation batch'],
  deepLinks: {},
  reads: ['TaxClose', 'AllocationBatch', 'AllocationSet', 'Transaction', 'Account', 'Category', 'Workspace'],
  writes: ['AllocationBatch', 'AllocationSet', 'AllocationLine'],
  relatedRoutes: ['/tax-close/[closeId]', '/transactions'],
}
