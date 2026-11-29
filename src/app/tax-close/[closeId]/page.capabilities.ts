import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/tax-close/[closeId]',
  title: 'Tax close detail',
  purpose: 'Work one tax-year close: reconcile statement periods, split transactions between rent, deposits, and expenses, review the bank-to-tax bridge, and freeze the handoff.',
  jobsToBeDone: [
    'Reconcile a statement period against the ledger',
    'Split a bank entry among rent, refundable deposits, or expenses',
    'Review candidate tax lines and unresolved amounts',
    'Freeze the close and export the handoff workbook',
  ],
  deepLinks: {},
  reads: ['TaxClose', 'StatementPeriod', 'Transaction', 'AllocationSet', 'CloseSnapshot'],
  writes: ['StatementPeriod', 'AllocationSet', 'CloseSnapshot'],
  relatedRoutes: ['/tax-close', '/transactions', '/portfolio'],
}
