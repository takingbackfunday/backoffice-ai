import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/transactions',
  title: 'Transactions',
  purpose: 'Browse, search, edit, categorise, and bulk-delete bank transactions.',
  jobsToBeDone: [
    'Search transactions by description, payee, category, or date',
    'Edit a transaction\'s category, payee, project, or notes',
    'Split a transaction into ledger lines with their own amounts, categories and projects',
    'Bulk delete duplicate or unwanted transactions',
    'Create a categorisation rule from an edited row',
    'Preview competing rules and confirm future Payee assignments for multiple bank descriptions',
    'Filter by account ID (including archived accounts) or project',
    'Record a new transaction in an active account',
  ],
  deepLinks: {},
  reads: ['Transaction', 'TransactionSplit', 'Category', 'Payee', 'Project', 'CategorizationRule'],
  writes: ['Transaction', 'TransactionSplit', 'CategorizationRule', 'SavedRuleChangeReceipt'],
  relatedRoutes: ['/upload', '/rules', '/bank-accounts'],
}
