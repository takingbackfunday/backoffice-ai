import { auth } from '@clerk/nextjs/server'
import { notFound, redirect } from 'next/navigation'
import { resolveIsTenantRole } from '@/lib/role-guard'
import { reviewPilotEnabled } from '@/lib/domain/review-pilot'
import { assignmentContext } from '@/lib/business-type'
import { AssignmentUpgrade } from '@/components/assignment-upgrade'
import { PageShell } from '@/components/layout/page-shell'

export const metadata = { title: 'Review — Backoffice AI' }

export default async function ReviewLayout({ children }: { children: React.ReactNode }) {
  if (!reviewPilotEnabled()) notFound()
  const { userId, sessionClaims } = await auth()
  if (!userId) redirect('/sign-in')
  if (await resolveIsTenantRole(userId, sessionClaims)) notFound()
  const assignments = await assignmentContext(userId)
  if (!assignments.businessType) redirect('/categories')
  return <PageShell breadcrumb={[{ label: 'Review', href: '/review' }]} contentWidth="lg">
    <AssignmentUpgrade {...assignments} />
    <div className="space-y-5 text-sm leading-relaxed [overflow-wrap:anywhere]">{children}</div>
  </PageShell>
}
