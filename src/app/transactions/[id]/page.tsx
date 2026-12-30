import { auth } from '@clerk/nextjs/server'
import { notFound, redirect } from 'next/navigation'
import { PageShell } from '@/components/layout/page-shell'
import { prisma } from '@/lib/prisma'
import { resolveIsTenantRole } from '@/lib/role-guard'

// A deliberate navigation out of a statement. Never use this live read to
// populate missing snapshot evidence or substitute a different linked bill.
export default async function TransactionDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ billId?: string | string[]; workOrderId?: string | string[] }>
}) {
  const { userId, sessionClaims } = await auth({ acceptsToken: 'session_token' })
  if (!userId) redirect('/sign-in')
  if (await resolveIsTenantRole(userId, sessionClaims)) notFound()
  const { id } = await params
  const { billId, workOrderId } = await searchParams
  if (!id || id.length > 128 || Array.isArray(billId) || Array.isArray(workOrderId)
    || billId === '' || workOrderId === '' || (workOrderId && !billId)
    || (billId && billId.length > 128) || (workOrderId && workOrderId.length > 128)) notFound()

  const row = await prisma.transaction.findFirst({
    where: { id, account: { userId } },
    select: {
      date: true, amount: true, description: true,
      account: { select: { name: true, currency: true } },
      payee: { select: { name: true, userId: true } },
      bill: { select: {
        id: true, userId: true, billNumber: true, issueDate: true, amount: true, status: true,
        workOrder: { select: { id: true, userId: true, title: true, status: true } },
      } },
    },
  })
  if (!row) notFound()
  const bill = row.bill?.userId === userId && row.bill.id === billId ? row.bill : null
  const order = bill?.workOrder?.userId === userId && bill.workOrder.id === workOrderId ? bill.workOrder : null
  if ((billId && !bill) || (workOrderId && !order)) notFound()

  return (
    <PageShell breadcrumb={[{ label: 'Transactions', href: '/transactions' }, { label: 'Bank entry' }]} contentWidth="md">
      <div className="space-y-5 text-sm">
        <h1 className="text-xl font-semibold">Current bank entry</h1>
        <p className="text-muted-foreground">These are the current records. They may differ from a saved statement.</p>
        <section className="space-y-2 rounded-md border p-4">
          <div className="flex flex-wrap justify-between gap-2">
            <h2 className="font-medium">{row.account.name} · {row.date.toISOString().slice(0, 10)}</h2>
            <span className="font-semibold tabular-nums">{row.amount.toFixed(2)} {row.account.currency}</span>
          </div>
          <p className="break-words">{row.description}</p>
          {row.payee?.userId === userId && <p>Payee: {row.payee.name}</p>}
        </section>
        {bill && (
          <section className="space-y-2 rounded-md border p-4">
            <h2 className="font-medium">Linked bill {bill.billNumber}</h2>
            <p>Issued {bill.issueDate.toISOString().slice(0, 10)} · {bill.status}</p>
            <p>Bill amount: {bill.amount.toFixed(2)} (currency not recorded on bill)</p>
          </section>
        )}
        {order && (
          <section className="space-y-2 rounded-md border p-4">
            <h2 className="font-medium">Work order · {order.status}</h2>
            <p className="break-words">{order.title}</p>
          </section>
        )}
      </div>
    </PageShell>
  )
}
