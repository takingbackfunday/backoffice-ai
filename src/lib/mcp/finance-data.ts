import type { Prisma } from '@/generated/prisma/client'
import { buildDuplicateHash } from '@/lib/dedup'
import { money } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import { z } from 'zod/v4'

export class FinanceInputError extends Error {}

export const id = z.string().trim().min(1).max(128)
export const name = z.string().trim().min(1).max(200)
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
  id: true, name: true, type: true, currency: true, institutionSchemaId: true, lastImportAt: true,
} satisfies Prisma.AccountSelect
export const categorySelect = { id: true, name: true, groupId: true, sortOrder: true } satisfies Prisma.CategorySelect
export const groupSelect = { id: true, name: true, sortOrder: true, scheduleRef: true, taxType: true } satisfies Prisma.CategoryGroupSelect
export const payeeSelect = { id: true, name: true, defaultCategoryId: true } satisfies Prisma.PayeeSelect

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

export function financeTransactionWhere(userId: string): Prisma.TransactionWhereInput {
  // Project (workspace) links are intentionally included: this account's data is
  // almost entirely tagged to PROPERTY projects, and excluding them hid it all.
  // Invoice/bill links stay excluded so the MCP never touches reconciled rows.
  return { account: { userId }, invoicePayment: null, invoicePaymentSuggestions: { none: {} }, bill: null }
}

export const transactionSelect = {
  id: true, date: true, amount: true, description: true, categoryId: true, category: true,
  accountId: true, payeeId: true, notes: true, tags: true, account: { select: { currency: true } },
  workspace: { select: { id: true, name: true, userId: true } },
} satisfies Prisma.TransactionSelect

export function serializeTransaction(userId: string, row: Prisma.TransactionGetPayload<{ select: typeof transactionSelect }>) {
  const { account, workspace, ...data } = row
  // A transaction's account and its linked project have independent owners.
  const project = workspace?.userId === userId ? workspace : null
  return {
    ...data, date: row.date.toISOString().slice(0, 10), amount: row.amount.toFixed(2), currency: account.currency,
    projectId: project?.id ?? null, projectName: project?.name ?? null,
  }
}

export const transactionInput = z.strictObject({
  date: z.iso.date(),
  amount: z.string().regex(/^-?\d{1,10}(?:\.\d{1,2})?$/).describe('Signed decimal string in the account currency; expenses negative, income positive.'),
  description: z.string().trim().min(1).max(1000),
  categoryId: id.nullable().optional(),
  payeeId: id.nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(100)).max(25).optional(),
})
export const transactionFields = transactionInput.shape
type TransactionInput = z.infer<typeof transactionInput>

export const dateFilters = { dateFrom: z.iso.date().optional(), dateTo: z.iso.date().optional() }

export function transactionFilter(userId: string, input: { accountId?: string; categoryId?: string; payeeId?: string; projectId?: string | null; search?: string; dateFrom?: string; dateTo?: string }): Prisma.TransactionWhereInput {
  const { accountId, categoryId, payeeId, projectId, search, dateFrom, dateTo } = input
  if (dateFrom && dateTo && dateFrom > dateTo) throw new FinanceInputError('dateFrom must be on or before dateTo.')
  return {
    ...financeTransactionWhere(userId), accountId, categoryId, payeeId,
    ...(projectId !== undefined ? { workspaceId: projectId } : {}),
    ...(projectId ? { workspace: { userId } } : {}),
    ...(search ? { description: { contains: search, mode: 'insensitive' } } : {}),
    ...(dateFrom || dateTo ? { date: {
      gte: dateFrom ? new Date(`${dateFrom}T00:00:00Z`) : undefined,
      lte: dateTo ? new Date(`${dateTo}T23:59:59.999Z`) : undefined,
    } } : {}),
  }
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
  if (!await prisma.account.findFirst({ where: { id: accountId, userId }, select: { id: true } })) {
    throw new FinanceInputError('Account not found.')
  }
  const data = await transactionData(userId, fields)
  const duplicateHash = buildDuplicateHash({ accountId, date: fields.date, amount: money(fields.amount).toString(), description: fields.description })
  return serializeTransaction(userId, await prisma.transaction.create({
    data: { ...data, accountId, date: data.date!, amount: data.amount!, description: fields.description, duplicateHash, rawData: {} },
    select: transactionSelect,
  }))
}

export async function updateTransaction(userId: string, transactionId: string, fields: Partial<TransactionInput>) {
  const data = await transactionData(userId, fields)
  return serializeTransaction(userId, await prisma.transaction.update({
    where: { id: transactionId, AND: financeTransactionWhere(userId) }, data, select: transactionSelect,
  }))
}
