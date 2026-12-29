import type { Prisma } from '@/generated/prisma/client'
import { buildDuplicateHash } from '@/lib/dedup'
import { money } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import { requireActiveAccount } from '@/lib/accounts'
import { acquirePeriodLockGate, assertDatesUnlocked } from '@/lib/period-locks/guard'
import { z } from 'zod/v4'
import { HAS_SPLITS } from '@/lib/ledger/splits'
import { SplitServiceError } from '@/lib/ledger/splits-service'
import { runMatchedLegShapeEdit } from '@/lib/transactions/movement-edit-guard'
import { editableTransactionWhere, financeTransactionWhere, id } from './finance-scope'

export { editableTransactionWhere, financeTransactionWhere, id } from './finance-scope'

export class FinanceInputError extends Error {}

export const name = z.string().trim().min(1).max(200)
export const signedAmount = z.string().regex(/^-?\d{1,10}(?:\.\d{1,2})?$/)
export const currencyCode = z.string().regex(/^[A-Z]{3}$/)
export const pagination = {
  page: z.number().int().min(1).max(1000).default(1),
  limit: z.number().int().min(1).max(100).default(25),
}
type Page = { page: number; limit: number }

export async function paged<T>({ page, limit }: Page, query: (window: { skip: number; take: number }) => Promise<T[]>) {
  const rows = await query({ skip: (page - 1) * limit, take: limit + 1 })
  return { items: rows.slice(0, limit), nextPage: rows.length > limit ? page + 1 : null }
}

export const accountSelect = {
  id: true, name: true, type: true, currency: true, institutionSchemaId: true, lastImportAt: true, archivedAt: true,
} satisfies Prisma.AccountSelect

type AccountRow = Prisma.AccountGetPayload<{ select: typeof accountSelect }>

/**
 * Serialize only the MCP account keys. Prisma returns `lastImportAt` as a
 * Date; the account output schema expects an ISO string or null. Lifecycle
 * fields (`archivedAt`, `updatedAt`) are never emitted — archived state is
 * exposed only as `isActive`.
 */
export function serializeAccount(row: AccountRow) {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    currency: row.currency,
    institutionSchemaId: row.institutionSchemaId,
    lastImportAt: row.lastImportAt?.toISOString() ?? null,
    isActive: row.archivedAt === null,
  }
}

/**
 * MCP boundary guard: every output schema declares timestamps/days as
 * strings, while Prisma rows carry Date instances. Explicit serializers stay
 * responsible for field formatting (full ISO vs `YYYY-MM-DD`); this deep pass
 * only guarantees no raw Date crosses the boundary when a tool forgets.
 * Non-plain objects (Decimal and the like) are left untouched.
 */
export function replaceDatesWithIsoStrings(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map(replaceDatesWithIsoStrings)
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) return value
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, replaceDatesWithIsoStrings(entry)]),
    )
  }
  return value
}
export const categorySelect = { id: true, name: true, groupId: true, sortOrder: true, statementRole: true, is1099Trackable: true } satisfies Prisma.CategorySelect
export const groupSelect = { id: true, name: true, sortOrder: true, scheduleRef: true, taxType: true } satisfies Prisma.CategoryGroupSelect
export const payeeSelect = { id: true, name: true, defaultCategoryId: true, vendorId: true, networkDisposition: true } satisfies Prisma.PayeeSelect
export const projectSelect = { id: true, name: true, slug: true, type: true, isActive: true, accountingRole: true } satisfies Prisma.ProjectSelect

/** Resolve category state identically for ledger review and the accountant export. */
export function resolveLedgerCategory<T extends { userId: string }>(
  userId: string, row: { categoryId: string | null; category: string | null; categoryRef: T | null },
) {
  if (row.categoryId !== null) {
    return row.categoryRef?.userId === userId
      ? { state: 'current' as const, record: row.categoryRef }
      : { state: 'uncategorized' as const }
  }
  const label = row.category?.trim()
  return label ? { state: 'legacy' as const, label } : { state: 'uncategorized' as const }
}

export function institutionWhere(userId: string) {
  return { OR: [{ isGlobal: true }, { createdByUserId: userId }] }
}

export async function requireCategory(userId: string, categoryId: string | null | undefined) {
  if (categoryId && !await prisma.category.findFirst({ where: { id: categoryId, userId }, select: { id: true } })) {
    throw new FinanceInputError('Category not found.')
  }
}

export async function requireGroup(userId: string, groupId: string | undefined) {
  if (groupId && !await prisma.categoryGroup.findFirst({ where: { id: groupId, userId }, select: { id: true } })) {
    throw new FinanceInputError('Category group not found.')
  }
}

/**
 * Read filters treat a missing or foreign ID as "Record not found." instead of
 * silently returning an empty page, matching obligations, Studio and export.
 */
async function requireOwned(userId: string, id: string | null | undefined, find: (where: { id: string; userId: string }) => Promise<unknown>) {
  if (id && !await find({ id, userId })) throw new FinanceInputError('Record not found.')
}

export function requireOwnedAccount(userId: string, accountId: string | undefined) {
  return requireOwned(userId, accountId, where => prisma.account.findFirst({ where, select: { id: true } }))
}

export function requireOwnedPayee(userId: string, payeeId: string | undefined) {
  return requireOwned(userId, payeeId, where => prisma.payee.findFirst({ where, select: { id: true } }))
}

export function requireOwnedProject(userId: string, projectId: string | null | undefined) {
  return requireOwned(userId, projectId, where => prisma.project.findFirst({ where, select: { id: true } }))
}

export function requireOwnedGroup(userId: string, groupId: string | undefined) {
  return requireOwned(userId, groupId, where => prisma.categoryGroup.findFirst({ where, select: { id: true } }))
}

/**
 * Default categories are virtual (`default-<userId>-...`) and may not have a
 * Category row. A foreign default ID still has to fail closed.
 */
export async function requireOwnedCategoryFilter(userId: string, categoryId: string | null | undefined) {
  if (!categoryId || categoryId.startsWith(`default-${userId}-`)) return
  await requireOwned(userId, categoryId, where => prisma.category.findFirst({ where, select: { id: true } }))
}

/**
 * Invoice ownership paths from `requireInvoice`, without a workspace ID
 * restriction. Invoice has no direct workspace relation.
 */
export function invoiceOwnerWhere(userId: string): Prisma.InvoiceWhereInput {
  return { OR: [
    { clientProfile: { project: { userId } } },
    { lease: { unit: { propertyProfile: { project: { userId } } } } },
    { tenant: { userId, leases: { some: { unit: { propertyProfile: { project: { userId } } } } } } },
    { applicant: { propertyProfile: { project: { userId } } } },
  ] }
}

export const transactionSelect = {
  id: true, date: true, amount: true, description: true, categoryId: true, category: true,
  accountId: true, payeeId: true, notes: true, tags: true, account: { select: { currency: true } },
  project: { select: { id: true, name: true, userId: true } },
} satisfies Prisma.TransactionSelect

export function serializeTransaction(userId: string, row: Prisma.TransactionGetPayload<{ select: typeof transactionSelect }>) {
  const { account, project: linkedProject, ...data } = row
  // A transaction's account and its linked project have independent owners.
  const project = linkedProject?.userId === userId ? linkedProject : null
  return {
    ...data, date: row.date.toISOString().slice(0, 10), amount: row.amount.toFixed(2), currency: account.currency,
    projectId: project?.id ?? null, projectName: project?.name ?? null,
  }
}

/** List/report select: base fields plus minimum evidence for linkage flags only. */
export function transactionListSelect(userId: string) {
  return {
    ...transactionSelect,
    splits: {
      select: {
        id: true, amount: true, categoryId: true, projectId: true, debtId: true, sortOrder: true, notes: true,
        project: { select: { id: true, name: true, userId: true } },
      },
      orderBy: [{ sortOrder: 'asc' as const }, { id: 'asc' as const }],
    },
    invoicePayment: {
      where: { voidedAt: null, invoice: invoiceOwnerWhere(userId) },
      select: { id: true },
    },
    invoicePaymentSuggestions: {
      where: { status: 'PENDING', userId, invoice: invoiceOwnerWhere(userId) },
      select: { id: true }, take: 1,
    },
    bill: {
      where: { workOrder: { userId, project: { userId } } },
      select: { id: true },
    },
  } satisfies Prisma.TransactionSelect
}

type TransactionListRow = Prisma.TransactionGetPayload<{ select: ReturnType<typeof transactionListSelect> }>

export function serializeTransactionList(userId: string, row: TransactionListRow) {
  const { invoicePayment, invoicePaymentSuggestions, bill, splits, ...base } = row
  return {
    ...serializeTransaction(userId, base),
    // Split lines are the canonical category/project of a split row; the
    // parent returns them so agents never infer from the cleared parent.
    splits: splits.map(split => {
      const project = split.project?.userId === userId ? split.project : null
      return {
        id: split.id,
        lineId: `${row.id}:${split.id}`,
        amount: split.amount.toFixed(2),
        categoryId: split.categoryId,
        projectId: project?.id ?? null,
        projectName: project?.name ?? null,
        debtId: split.debtId,
        sortOrder: split.sortOrder,
        notes: split.notes,
      }
    }),
    linkage: {
      invoicePayment: Boolean(invoicePayment),
      pendingInvoicePaymentSuggestion: invoicePaymentSuggestions.length > 0,
      bill: Boolean(bill),
    },
  }
}

export const transactionInput = z.strictObject({
  date: z.iso.date(),
  amount: signedAmount.describe('Signed decimal string in the account currency; expenses negative, income positive.'),
  description: z.string().trim().min(1).max(1000),
  categoryId: id.nullable().optional(),
  payeeId: id.nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(100)).max(25).optional(),
})
export const transactionFields = transactionInput.shape
type TransactionInput = z.infer<typeof transactionInput>

export const dateFilters = { dateFrom: z.iso.date().optional(), dateTo: z.iso.date().optional() }
export const amountFilters = {
  currency: currencyCode.optional().describe('Filter to accounts in this currency; required with amount bounds. No currency conversion.'),
  amountMin: signedAmount.optional().describe('Inclusive lower bound on signed amounts in the selected currency.'),
  amountMax: signedAmount.optional().describe('Inclusive upper bound on signed amounts in the selected currency.'),
}

type TransactionFilters = { accountId?: string; categoryId?: string | null; payeeId?: string; projectId?: string | null; search?: string; dateFrom?: string; dateTo?: string }
  & z.infer<z.ZodObject<typeof amountFilters>>

/**
 * Prisma's `contains` becomes `LIKE '%' || value || '%'`; escape the LIKE
 * metacharacters so a user searching for "50%" or "A_B" gets a literal match.
 */
export function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, char => `\\${char}`)
}

export function transactionFilter(userId: string, input: TransactionFilters): Prisma.TransactionWhereInput {
  const { accountId, categoryId, payeeId, projectId, search, dateFrom, dateTo, currency, amountMin, amountMax } = input
  if (dateFrom && dateTo && dateFrom > dateTo) throw new FinanceInputError('dateFrom must be on or before dateTo.')
  if ((amountMin !== undefined || amountMax !== undefined) && !currency) throw new FinanceInputError('Specify currency when filtering by amount.')
  if (amountMin !== undefined && amountMax !== undefined && money(amountMin).gt(amountMax)) {
    throw new FinanceInputError('amountMin must be less than or equal to amountMax.')
  }
  return {
    ...financeTransactionWhere(userId), accountId, categoryId, payeeId,
    ...(currency ? { account: { userId, currency } } : {}),
    ...(amountMin !== undefined || amountMax !== undefined ? { amount: { gte: amountMin, lte: amountMax } } : {}),
    ...(projectId !== undefined ? { projectId: projectId } : {}),
    ...(projectId ? { project: { userId } } : {}),
    ...(search ? { description: { contains: escapeLike(search), mode: 'insensitive' } } : {}),
    ...(dateFrom || dateTo ? { date: {
      gte: dateFrom ? new Date(`${dateFrom}T00:00:00Z`) : undefined,
      lte: dateTo ? new Date(`${dateTo}T23:59:59.999Z`) : undefined,
    } } : {}),
  }
}

/**
 * Line-level category/project scope (SDD §3.9): a transaction matches when any
 * of its ledger lines matches — split lines by their own category/project, the
 * parent when the row is unsplit. Used by `summarize_transactions` so filtered
 * totals agree with the statements, accountant export and pivot.
 */
export function ledgerLineScopeWhere(input: { categoryId?: string | null; projectId?: string | null }): Prisma.TransactionWhereInput[] {
  const conditions: Prisma.TransactionWhereInput[] = []
  if (input.categoryId !== undefined) {
    conditions.push({ OR: [
      { splits: { some: { categoryId: input.categoryId } } },
      { splits: { none: {} }, categoryId: input.categoryId },
    ] })
  }
  if (input.projectId !== undefined) {
    conditions.push({ OR: [
      { splits: { some: { projectId: input.projectId } } },
      { splits: { none: {} }, projectId: input.projectId },
    ] })
  }
  return conditions
}

async function transactionData(userId: string, input: Partial<TransactionInput>) {
  const { date, amount, categoryId, payeeId, ...rest } = input
  await requireCategory(userId, categoryId)
  if (payeeId && !await prisma.payee.findFirst({ where: { id: payeeId, userId }, select: { id: true } })) {
    throw new FinanceInputError('Payee not found.')
  }
  return {
    ...rest, categoryId, payeeId,
    // Clear legacy labels when explicitly changing or removing a category.
    ...(categoryId !== undefined ? { category: null } : {}),
    date: date === undefined ? undefined : new Date(`${date}T00:00:00Z`),
    amount: amount === undefined ? undefined : money(amount).toFixed(2),
  }
}

export async function createTransaction(userId: string, input: TransactionInput & { accountId: string }) {
  const { accountId, ...fields } = input
  const data = await transactionData(userId, fields)
  const duplicateHash = buildDuplicateHash({ accountId, date: fields.date, amount: money(fields.amount).toString(), description: fields.description })
  return prisma.$transaction(async tx => {
    // Period gate before the account lock (SDD §2): the gate serializes
    // against lock changes, then requireActiveAccount locks the account row
    // and rejects archived/missing/foreign destinations inside the same tx.
    await acquirePeriodLockGate(tx, userId, false)
    await assertDatesUnlocked(tx, userId, [data.date!])
    await requireActiveAccount(tx, userId, accountId)
    return serializeTransaction(userId, await tx.transaction.create({
      data: { ...data, accountId, date: data.date!, amount: data.amount!, description: fields.description, duplicateHash, rawData: {} },
      select: transactionSelect,
    }))
  })
}

export async function updateTransaction(userId: string, transactionId: string, fields: Partial<TransactionInput>) {
  const data = await transactionData(userId, fields)
  // Splits are canonical for category and amount: a category or amount change
  // must go through the split editor (409 HAS_SPLITS, SDD §3.9).
  if (fields.categoryId !== undefined || fields.amount !== undefined) {
    if (await prisma.transactionSplit.count({ where: { transactionId } }) > 0) {
      throw new SplitServiceError('This transaction has splits; edit its category or amount through the split editor instead.', 409, HAS_SPLITS)
    }
  }
  const write = (db: Pick<Prisma.TransactionClient, 'transaction'>) => db.transaction.update({
    // Enforce write eligibility in the update itself, not only in a pre-check.
    where: { id: transactionId, AND: editableTransactionWhere(userId) }, data, select: transactionSelect,
  })
  const updated = fields.amount !== undefined || fields.date !== undefined
    ? await runMatchedLegShapeEdit(userId, transactionId, write)
    : await write(prisma)
  return serializeTransaction(userId, updated)
}
