import type { Account, Prisma, PrismaClient } from '@/generated/prisma/client'
import { invalidateSnapshotCache } from '@/lib/agent/snapshot-cache'
import { ACTIVE_STATUSES } from '@/lib/bank-import/status'
import { DomainError, missing } from '@/lib/domain/errors'

type Tx = Prisma.TransactionClient
type AccountRow = Pick<Account, 'id' | 'name' | 'currency' | 'type' | 'institutionSchemaId' |
  'lastImportAt' | 'archivedAt' | 'updatedAt'>

// Callers writing dated records acquire the period gate first. Scope writers
// lock in ID order and include archived accounts, which remain valid history.
export async function lockOwnedAccounts(tx: Tx, userId: string, ids: string[]) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Account" WHERE "userId" = ${userId} AND id = ANY(${ids}::text[])
    ORDER BY id FOR UPDATE`
  if (rows.length !== new Set(ids).size) throw missing()
}

async function lockAccount(tx: Tx, userId: string, id: string, expectedUpdatedAt?: string) {
  const [row] = await tx.$queryRaw<AccountRow[]>`
    SELECT id, name, currency, type, "institutionSchemaId", "lastImportAt", "archivedAt", "updatedAt"
    FROM "Account" WHERE "userId" = ${userId} AND id = ${id} FOR UPDATE`
  if (!row) throw missing()
  if (expectedUpdatedAt && row.updatedAt.toISOString() !== expectedUpdatedAt) {
    throw new DomainError('Account changed. Refresh and review it again.', 412, 'ACCOUNT_CHANGED')
  }
  return row
}

export function assertActiveAccount<T extends { archivedAt: Date | null }>(row: T | null): T {
  if (!row) throw missing()
  if (row.archivedAt !== null) {
    throw new DomainError('Restore this account in Bank Accounts first.', 409, 'ACCOUNT_ARCHIVED')
  }
  return row
}

export async function requireActiveAccount(tx: Tx, userId: string, id: string) {
  return assertActiveAccount(await lockAccount(tx, userId, id))
}

async function pendingImport(tx: Tx, accountId: string) {
  return !!await tx.bankImportSession.findFirst({
    where: { accountId, status: { in: [...ACTIVE_STATUSES, 'CAPTURED'] } },
    select: { id: true },
  })
}

type Change = { name: string } | { archived: boolean }

export async function changeAccount(db: PrismaClient, userId: string, id: string, change: Change, expectedUpdatedAt?: string) {
  const result = await db.$transaction(async tx => {
    const row = await lockAccount(tx, userId, id, expectedUpdatedAt)
    if ('name' in change) assertActiveAccount(row)
    else if (change.archived && await pendingImport(tx, id)) {
      throw new DomainError('Finish or discard the bank import first.', 409, 'ACCOUNT_PENDING_IMPORT')
    }
    const updatedAt = new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1))
    const data = 'name' in change ? { name: change.name } : { archivedAt: change.archived ? updatedAt : null }
    return tx.account.update({
      where: { id, userId }, data: { ...data, updatedAt },
      select: { id: true, name: true, currency: true, type: true, institutionSchemaId: true,
        lastImportAt: true, archivedAt: true, updatedAt: true },
    })
  })
  invalidateSnapshotCache(userId)
  return result
}
