import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/activity',
  title: 'Activity',
  purpose: 'See recorded review decisions and proactive monitor findings in one newest-first feed.',
  jobsToBeDone: ['See what was decided in Review', 'See what proactive monitors surfaced', 'Jump back into a review from a receipt'],
  deepLinks: {},
  reads: ['ReviewReceipt', 'MonitorFinding', 'ProactiveMonitor'],
  writes: [],
  relatedRoutes: ['/review', '/review/[id]'],
}
