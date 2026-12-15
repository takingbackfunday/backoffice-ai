import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex } from '@noble/hashes/utils'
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
  return bytesToHex(sha256(importBaseKey(params.accountId, params) + suffix))
}

type BankRow = { date: Date | string; amount: string | number | Prisma.Decimal; description: string }

export function importBaseKey(accountId: string, row: BankRow) {
  return [accountId, new Date(row.date).toISOString().slice(0, 10), String(row.amount), row.description.trim().toLowerCase()].join('|')
}

/** Reconcile one complete file, not just its previously unseen rows. A repeated
 * bank row is distinct within a file but may also appear in a later file. */
export function reconcileImportDuplicates<T extends BankRow>(
  incomingRows: T[], existingCountsByBaseKey: ReadonlyMap<string, number>, accountId: string,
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
    const isDuplicate = occurrence < existing
    return { ...row, duplicateHash, occurrence, isDuplicate, overlapWarning: existing > 0 && !isDuplicate,
      existingCount: existing, baseHash: buildDuplicateHash({ ...row, amount: String(row.amount), accountId, occurrence: 0 }) }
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
    const sourceKeys = new Map<string, string>()
    const positions = new Map<string, number>()
    for (const row of rows) {
      const key = importBaseKey(accountId, row)
      const occurrence = positions.get(key) ?? 0
      positions.set(key, occurrence + 1)
      sourceKeys.set(buildDuplicateHash({ ...row, accountId, amount: String(row.amount), occurrence }), key)
    }
    const select = { date: true, amount: true, description: true, duplicateHash: true } as const
    const existing = await db.transaction.findMany({
      where: { accountId, date: { gte: new Date(days[0]), lt: end } },
      select,
    })
    // Bank hashes survive edits to date, memo and amount. Include moved rows
    // even outside this statement's date range; never rewrite their hashes.
    const found = new Set(existing.map(r => r.duplicateHash))
    const remaining = [...sourceKeys.keys()].filter(h => !found.has(h))
    for (let i = 0; i < remaining.length; i += 5000) {
      existing.push(...await db.transaction.findMany({
        where: { accountId, duplicateHash: { in: remaining.slice(i, i + 5000) } }, select,
      }))
    }
    for (const row of existing) {
      if (hashes.has(row.duplicateHash)) continue
      remember(row)
      const original = sourceKeys.get(row.duplicateHash)
      if (original && original !== importBaseKey(accountId, row)) counts.set(original, (counts.get(original) ?? 0) + 1)
    }
  }
  return {
    reconcile: <T extends BankRow>(file: T[]) => reconcileImportDuplicates(file, counts, accountId),
    // Allocate only for chosen rows. Fill gaps left by earlier exclusions;
    // source occurrence is for preview verification, not the storage slot.
    allocate<T extends BankRow>(selected: T[]) {
      const next = new Map<string, number>()
      return selected.map(row => {
        const key = importBaseKey(accountId, row)
        let occurrence = next.get(key) ?? 0
        let duplicateHash: string
        do {
          duplicateHash = buildDuplicateHash({ ...row, amount: String(row.amount), accountId, occurrence: occurrence++ })
        } while (hashes.has(duplicateHash))
        next.set(key, occurrence)
        return { ...row, duplicateHash }
      })
    },
    remember,
  }
}
