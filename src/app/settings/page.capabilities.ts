import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/settings',
  title: 'Settings',
  purpose: 'Manage user preferences, business info, payment methods, invoice templates, and invoice defaults with a live preview.',
  jobsToBeDone: [
    'Change business name, address, email, phone, VAT number, or website',
    'Add or edit payment methods (bank transfer, PayPal, Stripe, custom)',
    'Set default text for invoice notes and payment instructions',
    'Choose an invoice template (logo placement) and toggle the text business name',
    'Configure margin rules used in quote generation',
    'Review the bookkeeping period lock and snapshot drift; set or change the lock only in the app when enabled',
  ],
  deepLinks: {
    'business-name': '#business-name',
    'business-address': '#business-address',
    'invoice-template': '#invoice-template',
    'invoice-notes-default': '#invoice-notes-default',
    'payment-instructions': '#payment-instructions',
    'payment-methods': '#payment-methods',
    'margin-rules': '#margin-rules',
    'period-lock': '#period-lock',
  },
  reads: ['UserPreference', 'MarginRule', 'PeriodLock', 'CloseSnapshot', 'FinancialStatementSnapshot'],
  writes: ['UserPreference', 'MarginRule', 'PeriodLock', 'PeriodLockEvent'],
  relatedRoutes: ['/projects/[slug]/invoices/new'],
}
