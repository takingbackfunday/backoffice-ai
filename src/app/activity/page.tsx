import { auth } from '@clerk/nextjs/server'
import { notFound, redirect } from 'next/navigation'
import { resolveIsTenantRole } from '@/lib/role-guard'
import { globalIaV2Enabled } from '@/lib/domain/review-pilot'
import { assignmentContext } from '@/lib/business-type'
import { AssignmentUpgrade } from '@/components/assignment-upgrade'
import { PageShell } from '@/components/layout/page-shell'
import { ActivityFeed } from '@/components/activity/activity-feed'

export const metadata = { title: 'Activity — Backoffice AI' }
export const dynamic = 'force-dynamic'

export default async function ActivityPage() {
  if (!globalIaV2Enabled()) notFound()
  const { userId, sessionClaims } = await auth()
  if (!userId) redirect('/sign-in')
  if (await resolveIsTenantRole(userId, sessionClaims)) notFound()
  const assignments = await assignmentContext(userId)
  if (!assignments.businessType) redirect('/categories')
  return (
    <PageShell breadcrumb={[{ label: 'Activity', href: '/activity' }]} contentWidth="lg">
      <AssignmentUpgrade {...assignments} />
      <div className="space-y-5 text-sm leading-relaxed">
        <header>
          <p className="text-muted-foreground">Global IA</p>
          <h1 className="text-2xl font-semibold">Activity</h1>
        </header>
        <ActivityFeed />
      </div>
    </PageShell>
  )
}
