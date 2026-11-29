import { auth } from '@clerk/nextjs/server'
import { redirect, notFound } from 'next/navigation'
import { Sidebar } from '@/components/layout/sidebar'
import { Header } from '@/components/layout/header'
import { TaxCloseDetailClient } from '@/components/tax-close/tax-close-detail-client'
import { prisma } from '@/lib/prisma'
import { getCloseStatus, TaxCloseServiceError } from '@/lib/tax-close/service'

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

  const [accounts, workspaces] = await Promise.all([
    prisma.account.findMany({
      where: { userId },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    prisma.workspace.findMany({
      where: { userId },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
  ])

  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <div className="flex flex-1 flex-col min-w-0">
        <Header title={`Rental tax close — ${status.taxYear}`} />
        <main className="flex-1 p-6" role="main">
          <TaxCloseDetailClient
            initialStatus={status}
            accounts={accounts}
            workspaces={workspaces}
          />
        </main>
      </div>
    </div>
  )
}
