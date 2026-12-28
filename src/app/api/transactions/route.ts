import { authedRoute } from '@/lib/api-handler'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ok, created, badRequest } from '@/lib/api-response'
import { assignmentSelect, assertAssignmentAllowed, getUserBusinessType } from '@/lib/business-type'
import { buildDuplicateHash } from '@/lib/dedup'
import { parseAmount } from '@/lib/amount'
import { matchInvoicePayments } from '@/lib/invoice-matching'
import { matchReceiptTransactions } from '@/lib/receipt-matching'
import { projectFilter, withProjectAlias, withOwnedProjectRelation } from '@/lib/project-fields'
import {
  buildTransactionWhereParts, computeMatchedSplitAmount, hasLineLevelFilter,
  loadLineTotalsByCurrency, loadTotalsByCurrency,
  type TransactionFilters,
} from '@/lib/transactions/query'
import { requireActiveAccount } from '@/lib/accounts'
import { acquirePeriodLockGate } from '@/lib/period-locks/guard'
import { DomainError } from '@/lib/domain/errors'

const SORT_FIELDS = ['date', 'amount', 'description', 'category'] as const
type SortField = typeof SORT_FIELDS[number]

/**
 * Single-valued query params only: a repeated key is malformed and must fail
 * closed (400) rather than pick one value and silently broaden/narrow. The
 * present-but-empty case is left in the value for the shared builder, which
 * rejects it the same way.
 */
function singleParam(
  searchParams: URLSearchParams,
  name: string,
): { ok: true; value?: string } | { ok: false; error: string } {
  const values = searchParams.getAll(name)
  if (values.length > 1) {
    const error = name === 'accountId' || name === 'accountName'
      ? 'Choose a single account filter.'
      : `Choose a single ${name} filter.`
    return { ok: false, error }
  }
  return { ok: true, value: values[0] }
}

const MAX_PAGE = 1_000_000
const MAX_PAGE_SIZE = 200

/**
 * Strict pagination parsing: repeated, empty, non-integer, non-positive, or
 * unsafe-huge values are a 400 — never a NaN `skip`/`take` that surfaces as a
 * Prisma 500. `page` is bounded so `(page - 1) * pageSize` stays well inside
 * 32-bit range; `pageSize` keeps its existing 200 cap (clamped, not rejected)
 * once it is a valid positive integer.
 */
function paginationParam(
  searchParams: URLSearchParams,
  name: 'page' | 'pageSize',
  fallback: number,
): { ok: true; value: number } | { ok: false; error: string } {
  const single = singleParam(searchParams, name)
  if (!single.ok) return single
  if (single.value === undefined) return { ok: true, value: fallback }
  const raw = single.value.trim()
  if (!/^\d+$/.test(raw)) return { ok: false, error: `Invalid ${name} filter.` }
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 1) return { ok: false, error: `Invalid ${name} filter.` }
  if (name === 'page' && value > MAX_PAGE) return { ok: false, error: `Invalid ${name} filter.` }
  return { ok: true, value: name === 'pageSize' ? Math.min(MAX_PAGE_SIZE, value) : value }
}

/** Amount bounds go through the shared format-aware parser; garbage fails closed. */
function amountParam(raw: string | undefined): { ok: true; value?: number } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true }
  const value = parseAmount(raw, false)
  if (value === null || !Number.isFinite(value)) return { ok: false, error: 'Invalid amount filter.' }
  return { ok: true, value }
}

export const GET = authedRoute({
  handler: async ({ userId, request }) => {
    const { searchParams } = new URL(request.url)
    const filter = projectFilter(searchParams)
    if (!filter.ok) return badRequest(filter.error)
    const pageParam = paginationParam(searchParams, 'page', 1)
    if (!pageParam.ok) return badRequest(pageParam.error)
    const pageSizeParam = paginationParam(searchParams, 'pageSize', 50)
    if (!pageSizeParam.ok) return badRequest(pageSizeParam.error)
    const page = pageParam.value
    const pageSize = pageSizeParam.value

    // A present-but-empty or repeated account filter is malformed: reject it
    // rather than letting it broaden into an unfiltered list. A well-formed
    // ID (owned or not, archived or not) filters history exactly as given,
    // owner-scoped by the shared builder.
    const singles = {} as Record<string, string | undefined>
    for (const name of [
      'accountId', 'accountName', 'dateFrom', 'dateTo', 'search', 'description',
      'notes', 'payeeName', 'categoryId', 'categoryGroupId', 'amountMin', 'amountMax',
    ]) {
      const single = singleParam(searchParams, name)
      if (!single.ok) return badRequest(single.error)
      singles[name] = single.value
    }
    const amountMin = amountParam(singles.amountMin)
    if (!amountMin.ok) return badRequest(amountMin.error)
    const amountMax = amountParam(singles.amountMax)
    if (!amountMax.ok) return badRequest(amountMax.error)

    const filters: TransactionFilters = {
      ...(singles.accountId !== undefined ? { accountId: singles.accountId } : {}),
      ...(singles.accountName !== undefined ? { accountName: singles.accountName } : {}),
      ...(filter.projectId !== undefined ? { projectId: filter.projectId } : {}),
      ...(singles.dateFrom !== undefined ? { dateFrom: singles.dateFrom } : {}),
      ...(singles.dateTo !== undefined ? { dateTo: singles.dateTo } : {}),
      ...(singles.search !== undefined ? { search: singles.search } : {}),
      ...(singles.description !== undefined ? { description: singles.description } : {}),
      ...(singles.notes !== undefined ? { notes: singles.notes } : {}),
      ...(singles.payeeName !== undefined ? { payeeName: singles.payeeName } : {}),
      ...(singles.categoryId !== undefined ? { categoryId: singles.categoryId } : {}),
      ...(singles.categoryGroupId !== undefined ? { categoryGroupId: singles.categoryGroupId } : {}),
      ...(amountMin.value !== undefined ? { amountMin: amountMin.value } : {}),
      ...(amountMax.value !== undefined ? { amountMax: amountMax.value } : {}),
    }
    const built = buildTransactionWhereParts(userId, filters)
    if (!built.ok) return badRequest(built.error)
    const parts = built.parts
    const where = parts.fullWhere

    const rawSortBy = searchParams.get('sortBy') ?? 'date'
    const sortBy: SortField = (SORT_FIELDS as readonly string[]).includes(rawSortBy)
      ? (rawSortBy as SortField)
      : 'date'
    const sortDir = searchParams.get('sortDir') === 'asc' ? 'asc' : 'desc'

    // Count, page and totals share one read snapshot so a concurrent split
    // edit cannot tear them apart. Totals are always reported: parent-basis
    // with no line filter, matching-line portions with one (key omitted
    // only when line totals are unavailable — never a partial sum).
    const { total, transactions, totalsByCurrency } = await prisma.$transaction(async (tx) => {
      const total = await tx.transaction.count({ where })
      const transactions = await tx.transaction.findMany({
        where,
        include: {
          account: { include: { institution: true } },
          project: true,
          categoryRef: { include: { group: true } },
          payee: true,
          receipts: { select: { id: true } },
          splits: {
            include: {
              project: true,
              // Loaded only to evaluate the same-line predicate accurately;
              // stripped from the serialized split below.
              category: { select: { id: true, userId: true, groupId: true } },
            },
            orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
          },
        },
        // Secondary id ordering keeps identical primary keys (e.g. many
        // same-day entries) deterministic across pages — and identical to
        // the SSR initial list, which orders by date desc, id desc.
        orderBy: [{ [sortBy]: sortDir }, { id: sortDir }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      })
      const totalsByCurrency = hasLineLevelFilter(filters)
        ? await loadLineTotalsByCurrency(tx, userId, parts)
        : await loadTotalsByCurrency(tx, userId, parts.fullWhere)
      return { total, transactions, totalsByCurrency }
    }, { isolationLevel: 'RepeatableRead', timeout: 15_000 })

    return ok(transactions.map((tx) => {
      const matchedAmount = parts.linePredicates && tx.splits.length > 0
        ? computeMatchedSplitAmount(userId, tx.splits, parts.linePredicates)
        : undefined
      return {
        ...withOwnedProjectRelation(userId, tx),
        ...(matchedAmount !== undefined ? { matchedAmount } : {}),
        splits: tx.splits.map((split) => {
          const serializedSplit = withOwnedProjectRelation(userId, split)
          Reflect.deleteProperty(serializedSplit, 'category')
          return serializedSplit
        }),
      }
    }), {
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
      ...(totalsByCurrency !== undefined ? { totalsByCurrency } : {}),
    })
  },
})

const manual = withProjectAlias(z.object({
  accountId: z.string().min(1), date: z.union([z.string().date(), z.string().datetime({ offset: true })]),
  amount: z.union([z.number(), z.string()]), description: z.string().trim().min(1), categoryId: z.string().nullish(),
  payeeId: z.string().nullish(), notes: z.string().nullish(), projectId: z.string().min(1).nullish(),
}), 'canonical')
export const POST = authedRoute<void, z.infer<typeof manual>>({
  bodySchema: manual,
  handler: async ({ userId, body }) => {
    const { accountId, date, amount, description, categoryId, payeeId, notes } = body
    const projectId = body.projectId
    if (projectId != null && (typeof projectId !== 'string' || !projectId.trim())) return badRequest('Invalid assignment.')

    if (!accountId || !date || amount === undefined || amount === '' || !description) {
      return badRequest('accountId, date, amount and description are required')
    }

    const parsedAmount = typeof amount === 'number' ? amount : parseAmount(String(amount), false)
    if (parsedAmount == null || !Number.isFinite(parsedAmount)) return badRequest('Invalid amount')

    const duplicateHash = buildDuplicateHash({ accountId, date, amount: parsedAmount, description })

    try {
      // One writing transaction, in lock order: period gate first, then the
      // account row locks FOR UPDATE inside requireActiveAccount. A missing
      // or foreign account fails as NOT_FOUND; an archived one as
      // ACCOUNT_ARCHIVED (409) — either way nothing is created.
      const transaction = await prisma.$transaction(async (tx) => {
        await acquirePeriodLockGate(tx, userId, false)
        await requireActiveAccount(tx, userId, accountId)
        if (categoryId && !await tx.category.findFirst({ where: { id: categoryId, userId } })) {
          throw new DomainError('Category not found', 404, 'NOT_FOUND')
        }
        if (payeeId && !await tx.payee.findFirst({ where: { id: payeeId, userId } })) {
          throw new DomainError('Payee not found', 404, 'NOT_FOUND')
        }
        if (projectId) {
          const project = await tx.project.findFirst({
            where: { id: projectId, userId },
            select: assignmentSelect,
          })
          if (!project) throw new DomainError('Project not found or does not belong to you', 400, 'INVALID_REQUEST')
          assertAssignmentAllowed(await getUserBusinessType(userId, tx), project)
        }
        return tx.transaction.create({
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
      })
      // Matching runs after commit, outside the writing transaction.
      await Promise.allSettled([
        matchInvoicePayments(userId, [transaction.id]),
        matchReceiptTransactions(userId, [transaction.id]),
      ])
      return created(withOwnedProjectRelation(userId, transaction))
    } catch (e: unknown) {
      if (e && typeof e === 'object' && 'code' in e && (e as { code: string }).code === 'P2002') {
        return badRequest('Duplicate transaction')
      }
      throw e
    }
  },
})
