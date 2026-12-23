import { auth } from '@clerk/nextjs/server'
import { redirect, notFound } from 'next/navigation'
import Link from 'next/link'
import { Sidebar } from '@/components/layout/sidebar'
import { Header } from '@/components/layout/header'
import { TaxCloseDetailClient } from '@/components/tax-close/tax-close-detail-client'
import { BulkAllocationPreview } from '@/components/tax-close/bulk-allocation-preview'
import { ScheduleEPanel } from '@/components/tax-close/schedule-e-panel'
import { prisma } from '@/lib/prisma'
import { scopeOptions } from '@/lib/account-labels'
import { getCloseStatus, TaxCloseServiceError } from '@/lib/tax-close/service'
import { closeVelocityEnabled } from '@/lib/workspaces/close-velocity-config'

export default async function TaxCloseDetailPage({ params }: { params: Promise<{ closeId: string }> }) {
  const { closeId } = await params
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')

  let status
  try {
    status = await getCloseStatus(userId, closeId)
  } catch (error) {
    if (error instanceof TaxCloseServiceError && error.status === 404) notFound()
    throw error
  }

  const velocityEnabled = closeVelocityEnabled()
  const [accounts, projects, batches] = await Promise.all([
    prisma.account.findMany({
      where: { userId },
      select: { id: true, name: true, archivedAt: true },
      orderBy: { name: 'asc' },
    }),
    prisma.project.findMany({
      where: { userId },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    velocityEnabled ? prisma.allocationBatch.findMany({ where: { userId, closeId, kind: 'ALLOCATION' }, take: 20,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], select: { id: true, state: true, selectedCount: true, createdAt: true, expiresAt: true } }) : [],
  ])

  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <div className="flex flex-1 flex-col min-w-0">
        <Header title={`Rental tax close — ${status.taxYear}`} />
        <main className="flex-1 p-6" role="main">
          <TaxCloseDetailClient
            initialStatus={status}
            accounts={scopeOptions(accounts)}
            projects={projects}
          />
          {velocityEnabled && <BulkAllocationPreview closeId={closeId} projects={projects} />}
          <ScheduleEPanel closeId={closeId} />
          {batches.length > 0 && <section className="mt-4 space-y-2 rounded-lg border p-4 text-sm">
            <h2 className="font-semibold">Recent allocation batches</h2>
            <ul>{batches.map(batch => <li className="py-1" key={batch.id}>
              <Link className="underline" href={`/tax-close/${encodeURIComponent(closeId)}/batches/${batch.id}`}>
                {batch.createdAt.toISOString().slice(0, 10)} · {batch.selectedCount} rows · {batch.state === 'PENDING' && batch.expiresAt <= new Date() ? 'expired' : batch.state.toLowerCase()}
              </Link>
            </li>)}</ul>
          </section>}
        </main>
      </div>
    </div>
  )
}
