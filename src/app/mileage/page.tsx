import { auth } from '@clerk/nextjs/server'
import { redirect, notFound } from 'next/navigation'
import { PageShell } from '@/components/layout/page-shell'
import { prisma } from '@/lib/prisma'
import { mileage as mileageService } from '@/lib/mileage/server'
import { propertyAccountingEnabled } from '@/lib/tax-close/proration-service'
import { MileageClient } from '@/components/mileage/mileage-client'

export default async function MileagePage() {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')
  if (!propertyAccountingEnabled()) notFound()

  const year = new Date().getUTCFullYear()
  const [trips, summary, workspaces] = await Promise.all([
    mileageService.listMileageTrips(userId, { year }),
    // A year without a published IRS rate yet summarizes to an empty figure
    // rather than failing the page (the service fails closed on demand).
    mileageService.getMileageSummary(userId, { year }).catch(() => ({ totalCents: 0, periods: [], tripCount: 0 })),
    prisma.workspace.findMany({ where: { userId }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ])

  return (
    <PageShell breadcrumb={[{ label: 'Mileage' }]}>
      <MileageClient initialTrips={trips} initialSummary={summary} workspaces={workspaces} initialYear={year} />
    </PageShell>
  )
}
