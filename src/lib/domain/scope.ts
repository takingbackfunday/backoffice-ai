import { createHash } from 'node:crypto'
import type { Prisma } from '@/generated/prisma/client'
import { DomainError, invalid, missing, stale } from './errors'
import { IsoDateSchema, type ScopeInput } from './review-schemas'

export type Tx = Prisma.TransactionClient
export const day = (date: Date) => date.toISOString().slice(0, 10)
export const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
/** Account names are display labels: renaming an account must not change review facts. */
export const withoutAccountNames = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutAccountNames)
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value)
      .filter(([key, entry]) => typeof entry !== 'string' || (key !== 'account' && key !== 'accountName'))
      .map(([key, entry]) => [key, withoutAccountNames(entry)]))
  }
  return value
}
export const version = (row: { updatedAt: Date; splitRevision: number }) => ({
  updatedAt: row.updatedAt.toISOString(), splitRevision: row.splitRevision,
})
export type Scope = Pick<ScopeInput, 'periodStart' | 'periodEnd' | 'accountIds'>
export function range(scope: Scope) {
  const lt = new Date(scope.periodEnd)
  lt.setUTCDate(lt.getUTCDate() + 1)
  return { gte: new Date(scope.periodStart), lt }
}
export async function ownedAccounts(db: Tx, userId: string, scope: Scope) {
  if (!scope.accountIds.length || scope.periodEnd < scope.periodStart || !IsoDateSchema.safeParse(scope.periodStart).success ||
    !IsoDateSchema.safeParse(scope.periodEnd).success) throw invalid('Select accounts and a valid date range.')
  const accounts = await db.account.findMany({ where: { userId, id: { in: scope.accountIds } },
    select: { id: true, name: true, currency: true, lastImportAt: true, archivedAt: true, type: true,
      bankAccountHint: true, institution: { select: { name: true } } }, orderBy: { id: 'asc' } })
  if (accounts.length !== scope.accountIds.length) throw missing()
  return accounts
}
export async function reviewScope(db: Tx, userId: string, id: string) {
  const review = await db.financialReview.findFirst({ where: { id, userId }, include: {
    importLinks: { select: { importBatchId: true, importBatch: { select: { accountId: true } } } },
  } })
  if (!review) throw missing()
  const { periodStart, periodEnd, accountIds } = review
  const scope = { id, periodStart: day(periodStart), periodEnd: day(periodEnd), accountIds }
  await ownedAccounts(db, userId, scope)
  if (review.importLinks.some(l => !accountIds.includes(l.importBatch.accountId))) throw missing()
  return { review, scope }
}
export function scopedRows(userId: string, scope?: Scope) {
  return { account: { userId }, ...(scope && { accountId: { in: scope.accountIds }, date: range(scope) }) }
}
export function checkScope(row: { accountId: string; date: Date }, scope?: Scope) {
  if (scope && (!scope.accountIds.includes(row.accountId) || day(row.date) < scope.periodStart || day(row.date) > scope.periodEnd)) {
    throw new DomainError('This transaction is outside the review period or accounts.', 409, 'OUT_OF_SCOPE')
  }
}
export async function lockRows(tx: Tx, userId: string, ids: string[]) {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT t.id FROM "Transaction" t JOIN "Account" a ON a.id = t."accountId"
    WHERE a."userId" = ${userId} AND t.id = ANY(${ids}::text[]) ORDER BY t.id FOR UPDATE OF t`
  if (locked.length !== ids.length) throw missing()
}
export function checkVersion(row: { updatedAt: Date; splitRevision: number }, expected?: ReturnType<typeof version>) {
  if (!expected || version(row).updatedAt !== expected.updatedAt || row.splitRevision !== expected.splitRevision) throw stale()
}
