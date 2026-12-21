import { authedRoute } from '@/lib/api-handler'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ok, created, badRequest, notFound } from '@/lib/api-response'
import { assignmentSelect, assertAssignmentAllowed, getUserBusinessType } from '@/lib/business-type'
import { buildDuplicateHash } from '@/lib/dedup'
import { parseAmount } from '@/lib/amount'
import { matchInvoicePayments } from '@/lib/invoice-matching'
import { matchReceiptTransactions } from '@/lib/receipt-matching'
import type { Prisma } from '@/generated/prisma/client'

const SORT_FIELDS = ['date', 'amount', 'description', 'category'] as const
type SortField = typeof SORT_FIELDS[number]

export const GET = authedRoute({
  handler: async ({ userId, request }) => {
    const { searchParams } = new URL(request.url)
    if (searchParams.has('projectId') && searchParams.has('workspaceId') &&
        searchParams.get('projectId') !== searchParams.get('workspaceId')) return badRequest('Conflicting assignment fields.')
    const page = Math.max(1, parseInt(searchParams.get('page') ?? '1'))
    const pageSize = Math.min(200, Math.max(1, parseInt(searchParams.get('pageSize') ?? '50')))
    const accountId = searchParams.get('accountId') ?? undefined
    const projectId = searchParams.get('projectId') ?? searchParams.get('workspaceId') ?? undefined
    const dateFrom = searchParams.get('dateFrom') ?? undefined
    const dateTo = searchParams.get('dateTo') ?? undefined

    // Global search
    const search = searchParams.get('search') ?? undefined
    const searchAsNumber = search !== undefined ? parseFloat(search) : NaN

    // Targeted column filters
    const description = searchParams.get('description') ?? undefined
    const notes = searchParams.get('notes') ?? undefined
    const accountName = searchParams.get('accountName') ?? undefined
    const payeeName = searchParams.get('payeeName') ?? undefined
    const categoryId = searchParams.get('categoryId') ?? undefined
    const categoryGroupId = searchParams.get('categoryGroupId') ?? undefined
    const amountMinRaw = searchParams.get('amountMin') ?? undefined
    const amountMaxRaw = searchParams.get('amountMax') ?? undefined
    const amountMin = amountMinRaw !== undefined ? parseFloat(amountMinRaw) : undefined
    const amountMax = amountMaxRaw !== undefined ? parseFloat(amountMaxRaw) : undefined

    const rawSortBy = searchParams.get('sortBy') ?? 'date'
    const sortBy: SortField = (SORT_FIELDS as readonly string[]).includes(rawSortBy)
      ? (rawSortBy as SortField)
      : 'date'
    const sortDir = searchParams.get('sortDir') === 'asc' ? 'asc' : 'desc'

    // Split rows carry the project on their lines (parent workspaceId is
    // cleared while split), so a project filter must match either an
    // unsplit parent row or a split line for that project. The workspace
    // clause and the global-search clause both use OR, so combine them
    // under AND instead of letting one key overwrite the other.
    const assignment = projectId === 'unassigned'
      ? { OR: [{ projectId: null }, { project: { is: { accountingRole: 'UNATTRIBUTED' as const } } }] }
      : { projectId }
    const workspaceClause = projectId ? {
      OR: [
        { ...assignment, splits: { none: {} } },
        { splits: { some: assignment } },
      ],
    } : null
    const searchClause = search ? {
      OR: [
        { description: { contains: search, mode: 'insensitive' as const } },
        { notes: { contains: search, mode: 'insensitive' as const } },
        { category: { contains: search, mode: 'insensitive' as const } },
        { payee: { is: { name: { contains: search, mode: 'insensitive' as const } } } },
        { account: { name: { contains: search, mode: 'insensitive' as const } } },
        { categoryRef: { is: { name: { contains: search, mode: 'insensitive' as const } } } },
        { project: { is: { name: { contains: search, mode: 'insensitive' as const } } } },
        ...(!isNaN(searchAsNumber) ? [{ amount: searchAsNumber }, { amount: -searchAsNumber }] : []),
      ],
    } : null
    const andClauses: Prisma.TransactionWhereInput[] = []
    if (workspaceClause) andClauses.push(workspaceClause)
    if (searchClause) andClauses.push(searchClause)

    const where = {
      account: { userId, ...(accountName ? { name: accountName } : {}) },
      ...(accountId ? { accountId } : {}),
      ...(andClauses.length ? { AND: andClauses } : {}),
      ...(dateFrom || dateTo ? {
        date: {
          ...(dateFrom ? { gte: new Date(dateFrom) } : {}),
          ...(dateTo ? { lte: new Date(new Date(dateTo).setHours(23, 59, 59, 999)) } : {}),
        },
      } : {}),
      ...(description ? { description: { contains: description, mode: 'insensitive' as const } } : {}),
      ...(notes ? { notes: { contains: notes, mode: 'insensitive' as const } } : {}),
      ...(payeeName ? { payee: { is: { name: { contains: payeeName, mode: 'insensitive' as const } } } } : {}),
      ...(categoryId ? { categoryId } : {}),
      ...(categoryGroupId ? { categoryRef: { is: { groupId: categoryGroupId } } } : {}),
      ...(amountMin !== undefined && !isNaN(amountMin) ? { amount: { gte: amountMin } } : {}),
      ...(amountMax !== undefined && !isNaN(amountMax) ? {
        amount: {
          ...(amountMin !== undefined && !isNaN(amountMin) ? { gte: amountMin } : {}),
          lte: amountMax,
        },
      } : {}),
    }

    const [total, transactions] = await Promise.all([
      prisma.transaction.count({ where }),
      prisma.transaction.findMany({
        where,
        include: {
          account: { include: { institution: true } },
          project: true,
          categoryRef: { include: { group: true } },
          payee: true,
          receipts: { select: { id: true } },
          splits: { include: { project: true }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
        },
        orderBy: { [sortBy]: sortDir },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ])

    return ok(transactions.map((tx) => ({
      ...tx,
      workspace: tx.project,
      workspaceId: tx.projectId,
      splits: tx.splits.map((s) => ({ ...s, workspace: s.project, workspaceId: s.projectId })),
    })), {
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    })
  },
})

const manual = z.object({
  accountId: z.string().min(1), date: z.union([z.string().date(), z.string().datetime({ offset: true })]),
  amount: z.union([z.number(), z.string()]), description: z.string().trim().min(1), categoryId: z.string().nullish(),
  payeeId: z.string().nullish(), notes: z.string().nullish(), projectId: z.string().min(1).nullish(), workspaceId: z.string().min(1).nullish(),
})
export const POST = authedRoute<void, z.infer<typeof manual>>({
  bodySchema: manual,
  handler: async ({ userId, body }) => {
    const { accountId, date, amount, description, categoryId, payeeId, notes } = body
    if (body.projectId !== undefined && body.workspaceId !== undefined && body.projectId !== body.workspaceId) {
      return badRequest('Conflicting assignment fields.')
    }
    const projectId = body.projectId !== undefined ? body.projectId : body.workspaceId
    if (projectId != null && (typeof projectId !== 'string' || !projectId.trim())) return badRequest('Invalid assignment.')

    if (!accountId || !date || amount === undefined || amount === '' || !description) {
      return badRequest('accountId, date, amount and description are required')
    }

    const account = await prisma.account.findUnique({ where: { id: accountId } })
    if (!account || account.userId !== userId) return notFound('Account not found')
    if (categoryId && !await prisma.category.findFirst({ where: { id: categoryId, userId } })) return notFound('Category not found')
    if (payeeId && !await prisma.payee.findFirst({ where: { id: payeeId, userId } })) return notFound('Payee not found')

    if (projectId) {
      const project = await prisma.project.findFirst({
        where: { id: projectId, userId },
        select: assignmentSelect,
      })
      if (!project) return badRequest('Project not found or does not belong to you')
      assertAssignmentAllowed(await getUserBusinessType(userId), project)
    }

    const parsedAmount = typeof amount === 'number' ? amount : parseAmount(String(amount), false)
    if (parsedAmount == null || !Number.isFinite(parsedAmount)) return badRequest('Invalid amount')

    const duplicateHash = buildDuplicateHash({ accountId, date, amount: parsedAmount, description })

    try {
      const transaction = await prisma.transaction.create({
        data: {
          accountId,
          date: new Date(date),
          amount: parsedAmount,
          description,
          duplicateHash,
          rawData: {},
          ...(categoryId ? { categoryId } : {}),
          ...(payeeId ? { payeeId } : {}),
          ...(projectId ? { projectId } : {}),
          ...(notes ? { notes } : {}),
        },
        include: {
          account: { include: { institution: true } },
          project: true,
          categoryRef: { include: { group: true } },
          payee: true,
        },
      })
      await Promise.allSettled([
        matchInvoicePayments(userId, [transaction.id]),
        matchReceiptTransactions(userId, [transaction.id]),
      ])
      return created({ ...transaction, workspace: transaction.project, workspaceId: transaction.projectId })
    } catch (e: unknown) {
      if (e && typeof e === 'object' && 'code' in e && (e as { code: string }).code === 'P2002') {
        return badRequest('Duplicate transaction')
      }
      throw e
    }
  },
})
