import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/transactions/[id]',
  title: 'Bank entry',
  purpose: 'Inspect a current bank entry separately from its contribution to a financial statement.',
  jobsToBeDone: ['Check the whole bank amount', 'Inspect a specific linked bill or work order'],
  deepLinks: {},
  reads: ['Transaction', 'Account', 'Payee', 'Bill', 'WorkOrder'],
  writes: [],
  relatedRoutes: ['/transactions'],
}
