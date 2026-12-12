import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/mileage',
  title: 'Mileage log',
  purpose: 'Log business trips with substantiation fields and see IRS standard-rate deductions per property and rate period (feeds Schedule E Line 6 in the tax close).',
  jobsToBeDone: [
    'Log, edit and delete mileage trips with vehicle labels',
    'Filter trips by year and property',
    'See the standard-mileage deduction summary per property and rate period',
    'Export the trip log as CSV',
  ],
  deepLinks: {
    'trip-summary': 'Deduction summary cards and per-(property, rate period) totals above the trip table',
  },
  reads: ['MileageTrip', 'Workspace'],
  writes: ['MileageTrip'],
  relatedRoutes: ['/tax', '/fixed-assets', '/tax-close'],
}
