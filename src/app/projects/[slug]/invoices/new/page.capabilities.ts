import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/projects/[slug]/invoices/new',
  title: 'New invoice',
  purpose: 'Create a new invoice for a client or property project — add line items, set tax, dates, currency, and payment instructions.',
  jobsToBeDone: [
    'Add line items to a new invoice',
    'Set issue date and due date',
    'Apply tax (VAT, sales tax, etc.)',
    'Set the invoice currency',
    'Add notes and payment instructions',
    'Save a draft, or create & download the PDF to send via your own email',
    'Link the invoice to a specific job',
    'Convert expense transactions into line items with “From transactions” (tagging transactions to this project on Add)',
  ],
  deepLinks: {},
  reads: ['Workspace', 'ClientProfile', 'Job', 'PropertyProfile', 'Unit', 'Lease', 'Tenant', 'UserPreference', 'Transaction', 'TransactionSplit', 'Account'],
  writes: ['Invoice', 'InvoiceLineItem', 'Transaction'],
  editorContext: 'invoice',
  relatedRoutes: [
    '/settings#invoice-notes-default',
    '/settings#payment-instructions',
    '/projects/[slug]/invoices',
  ],
}
