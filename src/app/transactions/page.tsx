import { AssignmentLabelProvider } from '@/components/assignment-label'
import { AssignmentUpgrade } from '@/components/assignment-upgrade'
import { assignmentLabel } from '@/lib/terminology'
import { auth } from '@clerk/nextjs/server'
import { redirect } from 'next/navigation'
import { Sidebar } from '@/components/layout/sidebar'
import { Header } from '@/components/layout/header'
import { TransactionTable } from '@/components/transactions/transaction-table'
import { prisma } from '@/lib/prisma'
import { parsePreferences } from '@/types/preferences'
import { resolveAiSettings } from '@/lib/ai-settings'
import { projectFilter, redactProjectRelation } from '@/lib/project-fields'
import { transactionProjectScope } from '@/lib/transaction-project-scope'

const PAGE_SIZE = 200

function FilterAlert({ message, linkLabel }: { message: string; linkLabel: string }) {
  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <div className="flex flex-1 flex-col">
        <Header title="Transactions" />
        <main className="flex-1 p-6" role="main">
          <div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
            <span>{message}</span>{' '}
            <a className="underline underline-offset-2" href="/transactions">{linkLabel}</a>
          </div>
        </main>
      </div>
    </div>
  )
}

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<{
    accountId?: string | string[]
    categoryId?: string
    projectId?: string | string[]
    workspaceId?: string | string[]
    dateFrom?: string
    dateTo?: string
  }>
}) {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')

  const params = await searchParams
  // Both link spellings are accepted, but a conflict (or an empty/repeated
  // filter) is a visible failure — never silently drop it into "unfiltered".
  const project = projectFilter(params)
  if (!project.ok) {
    return <FilterAlert message={project.error} linkLabel="Open transactions without the project filter" />
  }

  // An account deep link is owner-validated before it seeds any filter: a
  // missing, repeated, empty, or foreign ID is a visible failure — never a
  // silent drop into the unfiltered (or empty-looking) list. A valid owned
  // account filters history whether archived or not.
  const accountParam = params.accountId
  const accountLinkAccountId = typeof accountParam === 'string' && accountParam.trim() ? accountParam : null
  if (accountParam !== undefined && !accountLinkAccountId) {
    return <FilterAlert message="That account link is not valid. Choose an account from Bank Accounts or open all transactions." linkLabel="Open transactions without the account filter" />
  }
  if (accountLinkAccountId && !await prisma.account.findFirst({
    where: { id: accountLinkAccountId, userId },
    select: { id: true },
  })) {
    return <FilterAlert message="That account link is not valid. Choose an account from Bank Accounts or open all transactions." linkLabel="Open transactions without the account filter" />
  }

  const initialFilters = {
    ...(accountLinkAccountId ? { accountId: accountLinkAccountId } : {}),
    ...(params.categoryId ? { categoryId: params.categoryId } : {}),
    ...(project.projectId ? { projectId: project.projectId } : {}),
  }

  const where = {
    account: { userId },
    ...(accountLinkAccountId ? { accountId: accountLinkAccountId } : {}),
    ...(params.categoryId ? { categoryId: params.categoryId } : {}),
    ...(project.projectId ? { AND: [transactionProjectScope(userId, project.projectId)] } : {}),
  }

  const [projects, categoryGroups, payees, accounts, total, transactions, prefRow] = await Promise.all([
    prisma.project.findMany({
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
      select: {
        id: true, name: true, currency: true, archivedAt: true,
        institution: { select: { name: true } },
      },
      // Name order keeps same-name siblings adjacent; ID breaks the tie.
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }),
    prisma.transaction.count({ where }),
    prisma.transaction.findMany({
      where,
      include: {
        account: { include: { institution: true } },
        project: true,
        categoryRef: { include: { group: true } },
        payee: true,
        splits: { include: { project: true }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
        receipts: { select: { id: true } },
      },
      orderBy: { date: 'desc' },
      take: PAGE_SIZE,
    }),
    prisma.userPreference.findUnique({ where: { userId } }),
  ])
  const aiSuggestionsEnabled = resolveAiSettings(parsePreferences(prefRow?.data)).ruleSuggestions

  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <div className="flex flex-1 flex-col">
        <Header title="Transactions" />
        <main className="flex-1 p-6" role="main">
          <AssignmentUpgrade projects={projects} businessType={prefRow?.businessType ?? null} />
          <AssignmentLabelProvider value={assignmentLabel(prefRow?.businessType, projects)} businessType={prefRow?.businessType}>
            <TransactionTable
              key={JSON.stringify([initialFilters, params.dateFrom, params.dateTo])}
              initialRows={transactions.map(tx => ({
                ...redactProjectRelation(userId, tx),
                splits: tx.splits.map(split => redactProjectRelation(userId, split)),
              }))}
              initialTotal={total}
              initialProjects={projects}
              initialCategoryGroups={categoryGroups.map((g) => ({
                id: g.id,
                name: g.name,
                categories: g.categories.map((c) => ({ id: c.id, name: c.name })),
              }))}
              initialPayees={payees}
              initialAccounts={accounts.map((a) => ({
                ...a,
                archivedAt: a.archivedAt?.toISOString() ?? null,
              }))}
              aiSuggestionsEnabled={aiSuggestionsEnabled}
              splitsEnabled={process.env.LEDGER_SPLITS_ENABLED === '1'}
              initialFilters={Object.keys(initialFilters).length > 0 ? initialFilters : undefined}
              initialDateFrom={params.dateFrom}
              initialDateTo={params.dateTo}
            />
          </AssignmentLabelProvider>
        </main>
      </div>
    </div>
  )
}
