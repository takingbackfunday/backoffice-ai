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
  const [{ trips, summary }, projects] = await Promise.all([
    // One shared trip fetch for the list + summary. A null summary (no
    // published IRS rate for the year yet) falls back to an empty figure
    // below; shared fetch errors propagate.
    mileageService.listMileageTripsWithSummary(userId, { year }),
    prisma.project.findMany({ where: { userId }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ])

  return (
    <PageShell breadcrumb={[{ label: 'Mileage' }]}>
      <MileageClient initialTrips={trips} initialSummary={summary ?? { totalCents: 0, periods: [], tripCount: 0 }} projects={projects} initialYear={year} />
    </PageShell>
  )
}
