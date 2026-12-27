import { auth } from '@clerk/nextjs/server'
import { redirect } from 'next/navigation'
import { Sidebar } from '@/components/layout/sidebar'
import { Header } from '@/components/layout/header'
import { ReceiptsPageClient } from '@/components/receipts/receipts-page-client'
import { EmailInPanel } from '@/components/receipts/email-in-panel'
import { inboundReceiptsEnabled } from '@/lib/inbound-receipts/config'
import { projectFilter } from '@/lib/project-fields'
import { safeReturnTo } from '@/lib/safe-return-to'
import { prisma } from '@/lib/prisma'

export const metadata = { title: 'Receipts — Backoffice AI' }

interface PageProps {
  searchParams: Promise<{
    projectId?: string | string[]
    workspaceId?: string | string[]
    upload?: string | string[]
    transactionId?: string | string[]
    receiptId?: string | string[]
    returnTo?: string | string[]
  }>
}

function FilterAlert({ message }: { message: string }) {
  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <div className="flex flex-1 flex-col">
        <Header title="Receipts" />
        <main className="flex-1 p-6" role="main">
          <div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
            <span>{message}</span>{' '}
            <a className="underline underline-offset-2" href="/receipts">Open all receipts</a>
          </div>
        </main>
      </div>
    </div>
  )
}

/** A repeated or empty deep-link key is a visible failure, never a dropped filter. */
function singleParam(value: string | string[] | undefined): { ok: true; value?: string } | { ok: false } {
  if (value === undefined) return { ok: true }
  const single = Array.isArray(value) ? (value.length === 1 ? value[0] : undefined) : value
  if (single === undefined || !single.trim() || single.length > 128) return { ok: false }
  return { ok: true, value: single }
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

  // Exact receipt navigation (D4): transactionId/receiptId deep links are
  // owner-validated on the server before they seed any scope. A repeated,
  // empty, missing, foreign, or mismatched-pair link renders an alert —
  // never a silent fall back to the unfiltered receipt list. An invalid
  // returnTo simply yields no "Back" link (the scope itself stays exact).
  const transactionParam = singleParam(params.transactionId)
  if (!transactionParam.ok) {
    return <FilterAlert message="That transaction link is not valid. Open a transaction from Transactions or view all receipts." />
  }
  const initialTransactionId = transactionParam.value
  const receiptParam = singleParam(params.receiptId)
  if (!receiptParam.ok) {
    return <FilterAlert message="That receipt link is not valid. Open a receipt from its transaction or view all receipts." />
  }
  const initialReceiptId = receiptParam.value
  const returnTo = safeReturnTo(params.returnTo) ?? undefined

  if (initialTransactionId) {
    const transaction = await prisma.transaction.findFirst({
      where: { id: initialTransactionId, account: { userId } },
      select: { id: true },
    })
    if (!transaction) {
      return <FilterAlert message="That transaction link is not valid. Open a transaction from Transactions or view all receipts." />
    }
  }
  if (initialReceiptId) {
    const receipt = await prisma.receipt.findFirst({
      where: { id: initialReceiptId, userId },
      select: { id: true, transactionId: true },
    })
    // When both targets are supplied they must describe the same link.
    if (!receipt || (initialTransactionId !== undefined && receipt.transactionId !== initialTransactionId)) {
      return <FilterAlert message="That receipt link is not valid. Open a receipt from its transaction or view all receipts." />
    }
  }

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
          <ReceiptsPageClient key={[filter.projectId, initialTransactionId, initialReceiptId].join(':')}
            projects={projects.filter(p => p.type === 'CLIENT' && p.isActive)}
            initialProjectId={filter.projectId}
            filterName={projects.find(p => p.id === filter.projectId)?.name}
            initialTransactionId={initialTransactionId}
            initialReceiptId={initialReceiptId}
            returnTo={returnTo}
            initialShowUpload={upload === '1'} />
          {inboundReceiptsEnabled() && <EmailInPanel />}
        </main>
      </div>
    </div>
  )
}
