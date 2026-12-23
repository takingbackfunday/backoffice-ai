import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/upload',
  title: 'Import transactions',
  purpose: 'Import bank transactions from files or fetch a Chase/N26 CSV through the attended bank-browser assistant, then review and map it before import.',
  jobsToBeDone: [
    'Choose an active account and import transactions from a CSV file',
    'Fetch a CSV from a supported bank after signing in and confirming the date range',
    'Drop a PDF bank statement to extract and import transactions',
    'Import a CSV or Excel statement with separate money-out and money-in columns',
    'Use AI suggestions to map CSV columns to the right fields',
    'Preview which transactions will be imported and which are duplicates',
    'Trigger automatic categorisation via rules after import',
  ],
  deepLinks: {},
  reads: ['Account', 'InstitutionSchema', 'CategorizationRule'],
  writes: ['Transaction', 'ImportBatch'],
  relatedRoutes: ['/transactions', '/rules', '/bank-accounts'],
}
