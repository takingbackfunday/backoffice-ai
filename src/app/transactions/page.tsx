import { AssignmentLabelProvider } from '@/components/assignment-label'
import { AssignmentUpgrade } from '@/components/assignment-upgrade'
import { assignmentLabel } from '@/lib/terminology'
import { auth } from '@clerk/nextjs/server'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Sidebar } from '@/components/layout/sidebar'
import { Header } from '@/components/layout/header'
import { TransactionTable } from '@/components/transactions/transaction-table'
import { prisma } from '@/lib/prisma'
import { parsePreferences } from '@/types/preferences'
import { resolveAiSettings } from '@/lib/ai-settings'
import { projectFilter, redactProjectRelation } from '@/lib/project-fields'
import {
  buildTransactionWhereParts, computeMatchedSplitAmount, hasLineLevelFilter,
  loadLineTotalsByCurrency, loadTotalsByCurrency,
  type TransactionFilters,
} from '@/lib/transactions/query'
import { safeReturnTo } from '@/lib/safe-return-to'
import { parseStoredTransactionViews } from '@/lib/transactions/saved-views'
import { sourceStatementCheckEnabled } from '@/lib/source-statements/flags'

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
            <Link className="underline underline-offset-2" href="/transactions">{linkLabel}</Link>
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
    page?: string | string[]
    categoryId?: string | string[]
    categoryGroupId?: string | string[]
    projectId?: string | string[]
    workspaceId?: string | string[]
    dateFrom?: string | string[]
    dateTo?: string | string[]
    returnTo?: string | string[]
  }>
}) {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')

  const params = await searchParams
  const rawPage = params.page ?? '1'
  if (typeof rawPage !== 'string' || !/^\d+$/.test(rawPage) || Number(rawPage) < 1 || Number(rawPage) > 1_000_000) {
    return <FilterAlert message="That page number is invalid." linkLabel="Open transactions" />
  }
  const initialPage = Number(rawPage)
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

  // A repeated or present-but-empty category/date filter is a visible
  // failure, never a silent drop into the unfiltered list (same rule as the
  // account link above). Valid values flow into the shared builder, which
  // re-validates them and owns all owner scoping.
  const categoryParam = params.categoryId
  if (Array.isArray(categoryParam) || (categoryParam !== undefined && !categoryParam.trim())) {
    return <FilterAlert message="That category link is not valid. Choose a category filter or open all transactions." linkLabel="Open transactions without the category filter" />
  }
  const categoryId = typeof categoryParam === 'string' ? categoryParam : undefined
  // categoryGroupId gets the same fail-closed single-param validation (R1a
  // makes it a first-class SSR filter instead of silently dropping it).
  const categoryGroupParam = params.categoryGroupId
  if (Array.isArray(categoryGroupParam) || (categoryGroupParam !== undefined && !categoryGroupParam.trim())) {
    return <FilterAlert message="That category group link is not valid. Choose a category group filter or open all transactions." linkLabel="Open transactions without the category group filter" />
  }
  const categoryGroupId = typeof categoryGroupParam === 'string' ? categoryGroupParam : undefined
  if (Array.isArray(params.dateFrom) || Array.isArray(params.dateTo)) {
    return <FilterAlert message="Choose a single date range: give one dateFrom and one dateTo." linkLabel="Open transactions without the date filter" />
  }
  const dateFrom = typeof params.dateFrom === 'string' ? params.dateFrom : undefined
  const dateTo = typeof params.dateTo === 'string' ? params.dateTo : undefined

  const filters: TransactionFilters = {
    ...(accountLinkAccountId ? { accountId: accountLinkAccountId } : {}),
    ...(categoryId ? { categoryId } : {}),
    ...(categoryGroupId ? { categoryGroupId } : {}),
    ...(project.projectId ? { projectId: project.projectId } : {}),
    ...(dateFrom !== undefined ? { dateFrom } : {}),
    ...(dateTo !== undefined ? { dateTo } : {}),
  }
  const built = buildTransactionWhereParts(userId, filters)
  if (!built.ok) {
    return <FilterAlert message={built.error} linkLabel="Open transactions without the date filter" />
  }
  const parts = built.parts

  const initialFilters = {
    ...(accountLinkAccountId ? { accountId: accountLinkAccountId } : {}),
    ...(categoryId ? { categoryId } : {}),
    ...(categoryGroupId ? { categoryGroupId } : {}),
    ...(project.projectId ? { projectId: project.projectId } : {}),
  }

  const [projects, categoryGroups, payees, accounts, prefRow] = await Promise.all([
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
    prisma.userPreference.findUnique({ where: { userId } }),
  ])
  const aiSuggestionsEnabled = resolveAiSettings(parsePreferences(prefRow?.data)).ruleSuggestions
  const sourceChecksEnabled = sourceStatementCheckEnabled()
  // R1b saved views: malformed stored entries are dropped here so they are
  // never offered for applying; scope itself is re-checked fail-closed on
  // apply (a deleted account/project/category/group blocks the view).
  const initialTransactionViews = parseStoredTransactionViews(parsePreferences(prefRow?.data).transactionViews)
  // Count, page and totals read from one repeatable-read snapshot so a
  // concurrent split edit cannot make the rows and their totals disagree.
  // Totals are line-basis while a line-level filter is active (matching
  // portions summed over the full filtered set, with `lineCount`); otherwise
  // the parent-basis full-set sums (archived accounts included via the
  // owner-scoped lookup).
  const [total, transactions, initialTotalsByCurrency] = await prisma.$transaction(async (tx) => {
    const total = await tx.transaction.count({ where: parts.fullWhere })
    const transactions = await tx.transaction.findMany({
      where: parts.fullWhere,
      include: {
        account: { include: { institution: true } },
        project: true,
        categoryRef: { include: { group: true } },
        payee: true,
        splits: {
          include: {
            project: true,
            // Loaded only to evaluate the same-line predicate accurately;
            // stripped from the serialized split below.
            category: { select: { id: true, userId: true, groupId: true } },
          },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        },
        receipts: { select: { id: true } },
      },
      // Secondary id ordering keeps same-day entries deterministic and
      // identical to the paginated API's date-desc order.
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
      take: PAGE_SIZE,
      skip: (initialPage - 1) * PAGE_SIZE,
    })
    const totals = hasLineLevelFilter(filters)
      ? await loadLineTotalsByCurrency(tx, userId, parts)
      : await loadTotalsByCurrency(tx, userId, parts.fullWhere)
    return [total, transactions, totals] as const
  }, { isolationLevel: 'RepeatableRead', timeout: 15_000 })
  const returnTo = safeReturnTo(params.returnTo)

  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <div className="flex flex-1 flex-col">
        <Header title="Transactions" />
        <main className="flex-1 p-6" role="main">
          <AssignmentUpgrade projects={projects} businessType={prefRow?.businessType ?? null} />
          <AssignmentLabelProvider value={assignmentLabel(prefRow?.businessType, projects)} businessType={prefRow?.businessType}>
            <TransactionTable
              key={JSON.stringify([initialFilters, dateFrom, dateTo, returnTo, initialPage])}
              initialPage={initialPage}
              initialRows={transactions.map(tx => ({
                ...redactProjectRelation(userId, tx),
                splits: tx.splits.map((split) => {
                  const serializedSplit = redactProjectRelation(userId, split)
                  Reflect.deleteProperty(serializedSplit, 'category')
                  return serializedSplit
                }),
                // Split parents show the portion matching the active line
                // filter alongside (never instead of) the bank amount.
                ...(parts.linePredicates != null && tx.splits.length > 0
                  ? { matchedAmount: computeMatchedSplitAmount(userId, tx.splits, parts.linePredicates) }
                  : {}),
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
              sourceChecksEnabled={sourceChecksEnabled}
              splitsEnabled={process.env.LEDGER_SPLITS_ENABLED === '1'}
              initialFilters={Object.keys(initialFilters).length > 0 ? initialFilters : undefined}
              initialDateFrom={dateFrom}
              initialDateTo={dateTo}
              initialTotalsByCurrency={initialTotalsByCurrency}
              initialTransactionViews={initialTransactionViews}
              returnTo={returnTo}
            />
          </AssignmentLabelProvider>
        </main>
      </div>
    </div>
  )
}
