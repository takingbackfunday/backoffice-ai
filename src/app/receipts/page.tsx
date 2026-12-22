import { auth } from '@clerk/nextjs/server'
import { redirect } from 'next/navigation'
import { Sidebar } from '@/components/layout/sidebar'
import { Header } from '@/components/layout/header'
import { ReceiptsPageClient } from '@/components/receipts/receipts-page-client'
import { EmailInPanel } from '@/components/receipts/email-in-panel'
import { inboundReceiptsEnabled } from '@/lib/inbound-receipts/config'
import { projectFilter } from '@/lib/project-fields'
import { prisma } from '@/lib/prisma'

export const metadata = { title: 'Receipts — Backoffice AI' }

interface PageProps {
  searchParams: Promise<{ projectId?: string | string[]; workspaceId?: string | string[]; upload?: string | string[] }>
}

export default async function ReceiptsPage({ searchParams }: PageProps) {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')

  const params = await searchParams
  // Canonical `projectId`, with the legacy `workspaceId` alias still accepted
  // so bookmarked/shared links keep working. Conflicting or repeated values
  // surface a visible error instead of silently dropping the filter.
  const filter = projectFilter(params)
  if (!filter.ok) {
    return (
      <div className="flex min-h-screen">
        <Sidebar />
        <div className="flex flex-1 flex-col">
          <Header title="Receipts" />
          <main className="flex-1" role="main">
            <div className="p-6">
              <p className="text-sm text-destructive font-medium">{filter.error}</p>
            </div>
          </main>
        </div>
      </div>
    )
  }
  const upload = Array.isArray(params.upload) ? params.upload[0] : params.upload

  const projects = await prisma.project.findMany({
    where: { userId, OR: [
      { type: 'CLIENT', isActive: true },
      ...(filter.projectId ? [{ id: filter.projectId }] : []),
    ] },
    select: { id: true, name: true, type: true, isActive: true },
    orderBy: { name: 'asc' },
  })

  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <div className="flex flex-1 flex-col">
        <Header title="Receipts" />
        <main className="flex-1" role="main">
          <ReceiptsPageClient key={filter.projectId}
            projects={projects.filter(p => p.type === 'CLIENT' && p.isActive)}
            initialProjectId={filter.projectId}
            filterName={projects.find(p => p.id === filter.projectId)?.name}
            initialShowUpload={upload === '1'} />
          {inboundReceiptsEnabled() && <EmailInPanel />}
        </main>
      </div>
    </div>
  )
}
