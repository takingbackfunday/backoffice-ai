import type { Account, Prisma, PrismaClient } from '@/generated/prisma/client'
import { invalidateSnapshotCache } from '@/lib/agent/snapshot-cache'
import { ACTIVE_STATUSES } from '@/lib/bank-import/status'
import { DomainError, missing } from '@/lib/domain/errors'
import { acquirePeriodLockGate } from '@/lib/period-locks/guard'
import { SOURCE_STATEMENT_ERASURE_WORDING } from '@/lib/source-statements/policy'

type Tx = Prisma.TransactionClient
type AccountRow = Pick<Account, 'id' | 'name' | 'currency' | 'type' | 'institutionSchemaId' |
  'lastImportAt' | 'archivedAt' | 'updatedAt'>

// Callers writing dated records acquire the period gate first. Scope writers
// share locks in ID order: reports may run concurrently, but DELETE's
// FOR UPDATE must wait. Archived accounts remain valid history.
export async function lockOwnedAccounts(tx: Tx, userId: string, ids: string[]) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Account" WHERE "userId" = ${userId} AND id = ANY(${ids}::text[])
    ORDER BY id FOR SHARE`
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

function pendingImport(tx: Tx, accountId: string, userId: string) {
  return tx.bankImportSession.findFirst({
    where: { accountId, userId, status: { in: [...ACTIVE_STATUSES, 'CAPTURED'] } },
    select: { id: true, status: true }, orderBy: { createdAt: 'desc' },
  })
}

export class PendingImportError extends DomainError {
  constructor(readonly captureId: string | null) {
    super('Finish or discard the bank import first.', 409, 'ACCOUNT_PENDING_IMPORT')
  }
}

type Change = { name: string } | { archived: boolean }

export async function changeAccount(db: PrismaClient, userId: string, id: string, change: Change, expectedUpdatedAt?: string) {
  const result = await db.$transaction(async tx => {
    const row = await lockAccount(tx, userId, id, expectedUpdatedAt)
    if ('name' in change) assertActiveAccount(row)
    else if (change.archived) {
      const session = await pendingImport(tx, id, userId)
      if (session) throw new PendingImportError(session.status === 'CAPTURED' ? session.id : null)
    }
    const updatedAt = new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1))
    const data = 'name' in change ? { name: change.name } : { archivedAt: change.archived ? updatedAt : null }
    return tx.account.update({
      where: { id, userId }, data: { ...data, updatedAt },
      select: { id: true, name: true, currency: true, type: true, institutionSchemaId: true,
        lastImportAt: true, archivedAt: true, updatedAt: true },
    })
  }, { timeout: 65_000 })
  invalidateSnapshotCache(userId)
  return result
}

export const SOURCE_STATEMENT_EVIDENCE_HINT =
  `${SOURCE_STATEMENT_ERASURE_WORDING} Contact the operator to purge it before deleting this account.`

type AccountBlocker = { label: string; count: number; hint?: string }

// One round trip and one snapshot for the entire review. Check by ID even on
// owner-stamped rows: a mismatched owner is a blocker, never a disclosure.
async function accountBlockers(db: Tx, userId: string, { id, lastImportAt }: Pick<AccountRow, 'id' | 'lastImportAt'>): Promise<AccountBlocker[]> {
  const rows = await db.$queryRaw<{ label: string; count: number; mismatch: boolean }[]>`
    WITH refs(label, owner) AS (
      SELECT 'transaction', ${userId}::text FROM "Transaction" WHERE "accountId" = ${id}
      UNION ALL SELECT 'import batch', ${userId} FROM "ImportBatch" WHERE "accountId" = ${id}
      UNION ALL SELECT 'import profile', "userId" FROM "ImportProfile" WHERE "accountId" = ${id}
      UNION ALL SELECT 'statement header', a."userId" FROM "ImportStatementHeader" h
        JOIN "ImportBatch" b ON b.id = h."importBatchId" JOIN "Account" a ON a.id = b."accountId" WHERE h."accountId" = ${id}
      UNION ALL SELECT 'source statement evidence batch', a."userId" FROM "SourceStatementBatch" b
        JOIN "Account" a ON a.id = b."accountId" WHERE b."accountId" = ${id}
      UNION ALL SELECT 'bank import session', "userId" FROM "BankImportSession" WHERE "accountId" = ${id}
      UNION ALL SELECT 'bank playbook', ${userId} FROM "BankPlaybook" WHERE "accountId" = ${id}
      UNION ALL SELECT 'bank credential', ${userId} FROM "EncryptedCredential" WHERE "accountId" = ${id}
      UNION ALL SELECT 'sync job', ${userId} FROM "SyncJob" WHERE "accountId" = ${id}
      UNION ALL SELECT 'statement period', "userId" FROM "StatementPeriod" WHERE "accountId" = ${id}
      UNION ALL SELECT 'balance anchor', "userId" FROM "AccountBalanceAnchor" WHERE "accountId" = ${id}
      UNION ALL SELECT 'tax close', "userId" FROM "TaxClose" WHERE ${id} = ANY("accountIds")
      UNION ALL SELECT 'financial statement set', "userId" FROM "FinancialStatementSet" WHERE ${id} = ANY("accountIds")
      UNION ALL SELECT 'financial review', "userId" FROM "FinancialReview" WHERE ${id} = ANY("accountIds")
      UNION ALL SELECT 'debt payment rule', "userId" FROM "DebtPaymentRule" WHERE "matchAccountId" = ${id}
      UNION ALL SELECT 'saved monitor', "userId" FROM "ProactiveMonitor" WHERE config->'accountIds' ? ${id}
      UNION ALL SELECT 'monitor finding', "userId" FROM "MonitorFinding" WHERE evidence#>'{scope,accountIds}' ? ${id}
      UNION ALL SELECT 'statement snapshot', "userId" FROM "FinancialStatementSnapshot" WHERE payload#>'{scope,accountIds}' ? ${id}
      UNION ALL SELECT 'tax close snapshot', "userId" FROM "CloseSnapshot"
        WHERE scope->'accounts' @> jsonb_build_array(jsonb_build_object('id', ${id}::text))
          OR "sourceVersions"->'periods' @> jsonb_build_array(jsonb_build_object('accountId', ${id}::text))
    )
    SELECT label, count(*)::int AS count, bool_or(owner IS DISTINCT FROM ${userId}) AS mismatch
    FROM refs GROUP BY label ORDER BY label`
  if (rows.some(row => row.mismatch)) return [{ label: 'linked record requiring review', count: 1 }]
  const pluralLabels: Record<string, string> = {
    'import batch': 'import batches',
    'source statement evidence batch': 'source statement evidence batches',
  }
  const blockers: AccountBlocker[] = rows.map(({ label, count }) => ({
    label: count === 1 ? label : pluralLabels[label] ?? `${label}s`,
    count,
    ...(label === 'source statement evidence batch' ? { hint: SOURCE_STATEMENT_EVIDENCE_HINT } : {}),
  }))
  if (lastImportAt && !rows.some(row => row.label === 'import batch')) blockers.push({ label: 'recorded import', count: 1 })
  return blockers
}

export async function accountImpact(db: PrismaClient, userId: string, id: string) {
  const row = await db.account.findFirst({ where: { id, userId },
    select: { id: true, name: true, updatedAt: true, archivedAt: true, lastImportAt: true } })
  if (!row) throw missing()
  const [blockers, pending] = await Promise.all([accountBlockers(db, userId, row), pendingImport(db, id, userId)])
  return { id, name: row.name, updatedAt: row.updatedAt.toISOString(), archivedAt: row.archivedAt?.toISOString() ?? null,
    blockers, pendingImport: !!pending, captureId: pending?.status === 'CAPTURED' ? pending.id : null }
}

const blocked = () => new DomainError('This account has linked records. Review them before continuing.', 409, 'ACCOUNT_BLOCKED')

export async function deleteAccount(db: PrismaClient, userId: string, id: string, expectedUpdatedAt: string) {
  try {
    await db.$transaction(async tx => {
      await acquirePeriodLockGate(tx, userId, false)
      const row = await lockAccount(tx, userId, id, expectedUpdatedAt)
      if ((await accountBlockers(tx, userId, row)).length) throw blocked()
      await tx.account.delete({ where: { id, userId }, select: { id: true } })
    }, { isolationLevel: 'ReadCommitted', timeout: 65_000 })
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'P2003') throw blocked()
    throw err
  }
  invalidateSnapshotCache(userId)
}
