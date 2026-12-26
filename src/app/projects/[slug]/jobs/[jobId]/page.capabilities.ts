import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/projects/[slug]/jobs/[jobId]',
  title: 'Job detail',
  purpose: 'View job invoices, payments, quotes and time, and manage subcontractor work orders.',
  jobsToBeDone: [
    'See all invoices and quotes linked to a specific job',
    'See invoiced sales excluding tax, payments recorded and outstanding including tax by currency',
    'Create a new work order for a subcontractor on this job',
    'Add a bill against an existing work order',
    'Change the job status (active, on hold, completed)',
    'Check approved and paid work-order bills',
  ],
  deepLinks: {},
  reads: ['Job', 'Invoice', 'InvoiceLineItem', 'InvoicePayment', 'Quote', 'WorkOrder', 'Bill', 'Vendor'],
  writes: ['Job', 'WorkOrder', 'Bill'],
  relatedRoutes: [
    '/projects/[slug]/jobs',
    '/projects/[slug]/invoices/new',
    '/projects/[slug]/work-orders',
    '/vendors',
  ],
}
