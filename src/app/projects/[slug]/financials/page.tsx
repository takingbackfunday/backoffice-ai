import { auth } from '@clerk/nextjs/server'
import { redirect, notFound } from 'next/navigation'
import { prisma } from '@/lib/prisma'
import { ProjectPageShell, getHubRoute } from '@/components/layout/project-page-shell'
import { money, toDisplay } from '@/lib/money'
import { getUserBusinessType } from '@/lib/business-type'
import { operatingLine } from '@/lib/domain/treatment'
import { isLegacyDualViewActive } from '@/lib/domain/legacy-view'

interface PageParams { params: Promise<{ slug: string }> }

export default async function ProjectFinancialsPage({ params }: PageParams) {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')

  const { slug } = await params

  const project = await prisma.workspace.findFirst({
    where: { userId, slug },
  })

  if (!project) notFound()

  const [transactions, receipts, type, legacyActive] = await Promise.all([
    prisma.transaction.findMany({
      // Ledger lines, not transactions (SDD §3.9): a split row's lines carry
      // the project, the parent row itself is unassigned while split.
      where: { account: { userId }, OR: [
        { workspaceId: project.id, splits: { none: {} } },
        { splits: { some: { workspaceId: project.id } } },
      ] },
      include: {
        categoryRef: true,
        account: { select: { currency: true } },
        securityDepositEvent: { select: { reversedAt: true } },
        payee: true,
        splits: {
          where: { workspaceId: project.id },
          include: { category: { select: { name: true, statementRole: true } } },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        },
      },
      orderBy: { date: 'desc' },
    }),
    prisma.receipt.findMany({
      where: { workspaceId: project.id, userId },
      orderBy: { createdAt: 'desc' },
    }),
    getUserBusinessType(userId),
    isLegacyDualViewActive(prisma, userId),
  ])

  // One display line per ledger line: a split row shows its lines on this
  // project, an unsplit row shows itself.
  const lines = transactions.flatMap(t => t.splits.length
    ? t.splits.map(split => ({
        key: split.id, date: t.date, description: t.description,
        categoryName: split.category?.name ?? '—', amount: split.amount,
        currency: t.account.currency, operating: operatingLine(type, project.accountingRole, split.category?.statementRole),
      }))
    : [{
        key: t.id, date: t.date, description: t.description,
        categoryName: t.categoryRef?.name ?? t.category ?? '—', amount: t.amount,
        currency: t.account.currency, operating: operatingLine(type, project.accountingRole, t.categoryRef?.statementRole,
          !!t.securityDepositEvent && !t.securityDepositEvent.reversedAt),
      }])

  const totals = new Map<string, { income: ReturnType<typeof money>; expenses: ReturnType<typeof money> }>()
  const bankTotals = new Map<string, { income: ReturnType<typeof money>; expenses: ReturnType<typeof money> }>()
  for (const line of lines) {
    const bank = bankTotals.get(line.currency) ?? { income: money(0), expenses: money(0) }
    if (line.amount.gt(0)) bank.income = bank.income.plus(line.amount)
    else bank.expenses = bank.expenses.minus(line.amount)
    bankTotals.set(line.currency, bank)
    if (!line.operating) continue
    const bucket = totals.get(line.currency) ?? { income: money(0), expenses: money(0) }
    if (line.amount.gt(0)) bucket.income = bucket.income.plus(line.amount)
    else bucket.expenses = bucket.expenses.minus(line.amount)
    totals.set(line.currency, bucket)
  }
  const fmt = (d: ReturnType<typeof money>, currency: string) => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(toDisplay(d))
  const currencies = legacyActive ? [...new Set([...bankTotals.keys(), ...totals.keys()])] : [...totals.keys()]
  const zero = () => ({ income: money(0), expenses: money(0) })
  const roleHidden = project.accountingRole === 'UNATTRIBUTED' || project.accountingRole === 'PERSONAL'

  const hub = getHubRoute(project.type)

  return (
    <ProjectPageShell
      project={project}
      slug={slug}
      breadcrumb={[hub, { label: project.name, href: `/projects/${slug}` }, { label: 'Financials' }]}
    >
      {legacyActive && (
        <div role="status" className="mb-4 space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <p><strong>Bank view vs Business view:</strong> Bank view includes every entry linked to this project. Business measures include only assigned operating lines.</p>
          {roleHidden && (
            <p>
              This project is {project.accountingRole === 'PERSONAL' ? 'a Personal destination' : 'Unassigned (legacy Unattributed)'}.
              Its activity is shown in Bank view but excluded from business measures and reports until each entry is assigned.
            </p>
          )}
        </div>
      )}
      {/* KPI row */}
      {currencies.map(currency => legacyActive ? (
        <div key={currency} className="space-y-3 mb-6">
          <div className="grid grid-cols-3 gap-4">
            {(() => {
              const { income, expenses } = bankTotals.get(currency) ?? zero()
              return <>
                <div className="rounded-lg border p-4">
                  <p className="text-xs text-muted-foreground mb-1">Bank view income · {currency}</p>
                  <p className="text-xl font-semibold text-green-700">{fmt(income, currency)}</p>
                </div>
                <div className="rounded-lg border p-4">
                  <p className="text-xs text-muted-foreground mb-1">Bank view expenses</p>
                  <p className="text-xl font-semibold text-red-700">{fmt(expenses, currency)}</p>
                </div>
                <div className="rounded-lg border p-4">
                  <p className="text-xs text-muted-foreground mb-1">Bank view net</p>
                  <p className={`text-xl font-semibold ${income.gte(expenses) ? 'text-green-700' : 'text-red-700'}`}>
                    {fmt(income.minus(expenses), currency)}
                  </p>
                </div>
              </>
            })()}
          </div>
          <div className="grid grid-cols-3 gap-4">
            {(() => {
              const { income, expenses } = totals.get(currency) ?? zero()
              return <>
                <div className="rounded-lg border p-4">
                  <p className="text-xs text-muted-foreground mb-1">Business measures income (assigned only) · {currency}</p>
                  <p className="text-xl font-semibold text-green-700">{fmt(income, currency)}</p>
                </div>
                <div className="rounded-lg border p-4">
                  <p className="text-xs text-muted-foreground mb-1">Business measures expenses</p>
                  <p className="text-xl font-semibold text-red-700">{fmt(expenses, currency)}</p>
                </div>
                <div className="rounded-lg border p-4">
                  <p className="text-xs text-muted-foreground mb-1">Business measures net</p>
                  <p className={`text-xl font-semibold ${income.gte(expenses) ? 'text-green-700' : 'text-red-700'}`}>
                    {fmt(income.minus(expenses), currency)}
                  </p>
                </div>
              </>
            })()}
          </div>
        </div>
      ) : (
        <div key={currency} className="grid grid-cols-3 gap-4 mb-6">
          {(() => {
            const { income, expenses } = totals.get(currency) ?? zero()
            return <>
              <div className="rounded-lg border p-4">
                <p className="text-xs text-muted-foreground mb-1">Income · {currency}</p>
                <p className="text-xl font-semibold text-green-700">{fmt(income, currency)}</p>
              </div>
              <div className="rounded-lg border p-4">
                <p className="text-xs text-muted-foreground mb-1">Expenses</p>
                <p className="text-xl font-semibold text-red-700">{fmt(expenses, currency)}</p>
              </div>
              <div className="rounded-lg border p-4">
                <p className="text-xs text-muted-foreground mb-1">Net</p>
                <p className={`text-xl font-semibold ${income.gte(expenses) ? 'text-green-700' : 'text-red-700'}`}>
                  {fmt(income.minus(expenses), currency)}
                </p>
              </div>
            </>
          })()}
        </div>
      ))}

      {/* Transactions table */}
      <div className="rounded-lg border overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left px-4 py-2 font-medium">Date</th>
              <th className="text-left px-4 py-2 font-medium">Description</th>
              <th className="text-left px-4 py-2 font-medium">Category</th>
              <th className="text-right px-4 py-2 font-medium">Amount</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {lines.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-muted-foreground">
                  No transactions linked to this project.
                </td>
              </tr>
            ) : (
              lines.map(line => (
                <tr key={line.key} className="hover:bg-muted/20">
                  <td className="px-4 py-2 text-muted-foreground">
                    {new Date(line.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                  </td>
                  <td className="px-4 py-2">{line.description}</td>
                  <td className="px-4 py-2 text-muted-foreground">{line.categoryName}</td>
                  <td className={`px-4 py-2 text-right font-medium ${line.amount.gt(0) ? 'text-green-700' : 'text-red-700'}`}>
                    {fmt(money(line.amount), line.currency)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Receipts section */}
      <div className="mt-8">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-semibold">Receipts</h2>
          <a
            href={`/receipts?workspaceId=${project.id}`}
            className="text-xs text-muted-foreground hover:underline"
          >
            View all →
          </a>
        </div>
        {receipts.length === 0 ? (
          <div className="rounded-lg border px-4 py-8 text-center text-sm text-muted-foreground">
            No receipts linked to this project.{' '}
            <a href={`/receipts?upload=1&workspaceId=${project.id}`} className="underline">
              Add one
            </a>
          </div>
        ) : (
          <div className="rounded-lg border overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-muted/50">
                <tr>
                  <th className="text-left px-4 py-2 font-medium w-16">Photo</th>
                  <th className="text-left px-4 py-2 font-medium">Vendor</th>
                  <th className="text-left px-4 py-2 font-medium">Date</th>
                  <th className="text-right px-4 py-2 font-medium">Total</th>
                  <th className="text-left px-4 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {receipts.map(r => {
                  const data = r.extractedData as Record<string, unknown> | null
                  const vendor = data?.vendor ? String(data.vendor) : null
                  const total = data?.total != null ? Number(data.total) : null
                  const dateStr = data?.date ? String(data.date) : null
                  const STATUS_LABELS: Record<string, string> = {
                    PROCESSING: 'Processing',
                    NEEDS_REVIEW: 'Needs review',
                    READY: 'Ready',
                    INVOICED: 'Invoiced',
                    FAILED: 'Failed',
                  }
                  const STATUS_COLORS: Record<string, string> = {
                    PROCESSING: 'text-amber-700',
                    NEEDS_REVIEW: 'text-amber-700',
                    READY: 'text-green-700',
                    INVOICED: 'text-blue-700',
                    FAILED: 'text-red-700',
                  }
                  return (
                    <tr key={r.id} className="hover:bg-muted/20">
                      <td className="px-4 py-2">
                        {r.thumbnailUrl ? (
                          <img
                            src={r.thumbnailUrl}
                            alt="Receipt"
                            width={40}
                            height={40}
                            className="rounded object-cover"
                            style={{ width: 40, height: 40 }}
                          />
                        ) : (
                          <div className="w-10 h-10 rounded bg-muted flex items-center justify-center text-muted-foreground text-xs">
                            —
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2">{vendor ?? <span className="text-muted-foreground">—</span>}</td>
                      <td className="px-4 py-2 text-muted-foreground">
                        {dateStr
                          ? new Date(dateStr).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                          : '—'}
                      </td>
                      <td className="px-4 py-2 text-right font-medium">
                        {total != null
                          ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(total)
                          : <span className="text-muted-foreground">—</span>}
                      </td>
                      <td className={`px-4 py-2 text-xs font-medium ${STATUS_COLORS[r.status] ?? 'text-muted-foreground'}`}>
                        {STATUS_LABELS[r.status] ?? r.status}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </ProjectPageShell>
  )
}
