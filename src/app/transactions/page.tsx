import { auth } from '@clerk/nextjs/server'
import { redirect } from 'next/navigation'
import { Sidebar } from '@/components/layout/sidebar'
import { Header } from '@/components/layout/header'
import { TransactionTable } from '@/components/transactions/transaction-table'
import { AttributionPreviewPanel } from '@/components/transactions/attribution-preview'
import { TaxWarningsPanel } from '@/components/transactions/tax-warnings'
import { prisma } from '@/lib/prisma'
import { parsePreferences } from '@/types/preferences'
import { closeVelocityEnabled } from '@/lib/workspaces/close-velocity-config'
import { changeSetOrigin } from '@/lib/finance/ledger-change-sets/config'

const PAGE_SIZE = 200

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<{ accountId?: string; categoryId?: string; projectId?: string; dateFrom?: string; dateTo?: string }>
}) {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')

  const params = await searchParams
  const initialFilters = {
    ...(params.accountId ? { accountId: params.accountId } : {}),
    ...(params.categoryId ? { categoryId: params.categoryId } : {}),
    ...(params.projectId ? { projectId: params.projectId } : {}),
  }

  const where = { account: { userId } }

  const [projects, categoryGroups, payees, accounts, total, transactions, prefRow] = await Promise.all([
    prisma.workspace.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.categoryGroup.findMany({
      where: { userId },
      include: { categories: { orderBy: { sortOrder: 'asc' } } },
      orderBy: { sortOrder: 'asc' },
    }),
    prisma.payee.findMany({
      where: { userId },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    prisma.account.findMany({
      where: { userId },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    prisma.transaction.count({ where }),
    prisma.transaction.findMany({
      where,
      include: {
        account: { include: { institution: true } },
        workspace: true,
        categoryRef: { include: { group: true } },
        payee: true,
        splits: { include: { workspace: true }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
      },
      orderBy: { date: 'desc' },
      take: PAGE_SIZE,
    }),
    prisma.userPreference.findUnique({ where: { userId } }),
  ])
  const aiSuggestionsEnabled = !!parsePreferences(prefRow?.data).aiRuleSuggestions

  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <div className="flex flex-1 flex-col">
        <Header title="Transactions" />
        <main className="flex-1 p-6" role="main">
          {closeVelocityEnabled() && <AttributionPreviewPanel projects={projects.map(({ id, name }) => ({ id, name }))} canPropose={!!changeSetOrigin()} />}
          {closeVelocityEnabled() && <TaxWarningsPanel />}
          <TransactionTable
            initialRows={transactions as never}
            initialTotal={total}
            initialWorkspaces={projects}
            initialCategoryGroups={categoryGroups.map((g) => ({
              id: g.id,
              name: g.name,
              categories: g.categories.map((c) => ({ id: c.id, name: c.name })),
            }))}
            initialPayees={payees}
            initialAccounts={accounts}
            aiSuggestionsEnabled={aiSuggestionsEnabled}
            splitsEnabled={process.env.LEDGER_SPLITS_ENABLED === '1'}
            initialFilters={Object.keys(initialFilters).length > 0 ? initialFilters : undefined}
            initialDateFrom={params.dateFrom}
            initialDateTo={params.dateTo}
          />
        </main>
      </div>
    </div>
  )
}
