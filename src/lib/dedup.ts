import { createHash } from 'crypto'
import type { Prisma } from '@/generated/prisma/client'

/**
 * Generates a SHA-256 hash used to detect duplicate transactions.
 * Based on accountId + date + amount + description to catch exact duplicates
 * from re-imported CSVs. occurrence (0-based) distinguishes genuine repeats of
 * the same transaction within one file; occurrence 0 produces the same hash as
 * before, for backward compatibility.
 */
export function buildDuplicateHash(params: {
  accountId: string
  date: Date | string
  amount: string | number
  description: string
  occurrence?: number
}): string {
  const suffix = params.occurrence && params.occurrence > 0 ? `|#${params.occurrence}` : ''
  return createHash('sha256').update(importBaseKey(params.accountId, params) + suffix).digest('hex')
}

type BankRow = { date: Date | string; amount: string | number | Prisma.Decimal; description: string }

export function importBaseKey(accountId: string, row: BankRow) {
  return [accountId, new Date(row.date).toISOString().slice(0, 10), String(row.amount), row.description.trim().toLowerCase()].join('|')
}

/** Reconcile one complete file, not just its previously unseen rows. A repeated
 * bank row is distinct within a file but may also appear in a later file. */
export function reconcileImportDuplicates<T extends BankRow>(
  incomingRows: T[], existingCountsByBaseKey: ReadonlyMap<string, number>, accountId: string,
  storedHashes: ReadonlySet<string> = new Set(),
) {
  const counts = new Map<string, number>()
  return incomingRows.map(row => {
    const key = importBaseKey(accountId, row)
    const existing = existingCountsByBaseKey.get(key) ?? 0
    const occurrence = counts.get(key) ?? 0
    counts.set(key, occurrence + 1)
    const duplicateHash = buildDuplicateHash({
      accountId, date: row.date, description: row.description, amount: String(row.amount), occurrence,
    })
    const isDuplicate = occurrence < existing || storedHashes.has(duplicateHash)
    return { ...row, duplicateHash, occurrence, isDuplicate, overlapWarning: existing > 0 && !isDuplicate }
  })
}

/** Preview and commit use the same snapshot policy. At commit the caller locks
 * the account before fetching the range. Advance counts between files only. */
export async function importHistory(db: Pick<Prisma.TransactionClient, 'transaction'>, accountId: string, rows: BankRow[]) {
  const counts = new Map<string, number>()
  const hashes = new Set<string>()
  function remember(row: BankRow & { duplicateHash: string }) {
    const key = importBaseKey(accountId, row)
    counts.set(key, (counts.get(key) ?? 0) + 1)
    hashes.add(row.duplicateHash)
  }
  if (rows.length) {
    const days = rows.map(r => new Date(r.date).toISOString().slice(0, 10)).sort()
    const end = new Date(days[days.length - 1])
    end.setUTCDate(end.getUTCDate() + 1)
    const existing = await db.transaction.findMany({
      where: { accountId, date: { gte: new Date(days[0]), lt: end } },
      select: { date: true, amount: true, description: true, duplicateHash: true },
    })
    existing.forEach(remember)
  }
  return {
    reconcile: <T extends BankRow>(file: T[]) => reconcileImportDuplicates(file, counts, accountId, hashes),
    remember,
  }
}
