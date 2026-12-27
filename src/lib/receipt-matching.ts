/**
 * Post-import receipt-transaction matching (Slice A / C1).
 *
 * Auto-linking is deliberately conservative: a receipt links only when it
 * has exactly one compatible transaction AND that transaction has exactly
 * one compatible receipt in the full eligible universe, so ambiguous
 * amounts/dates never link arbitrarily. Manual links are never touched:
 * only receipts with `transactionId IS NULL` and status NEEDS_REVIEW/READY
 * are considered, and writes re-verify that under the transaction row lock.
 *
 * Compatibility (see docs/proposals/sdd-bank-to-books.md §2):
 *   - receipt total strictly positive, debit-only (tx amountCents < 0)
 *   - strict 3-letter ISO currency equality (receipt OCR currency and
 *     account currency both normalized; raw symbols degrade to no-link)
 *   - receipt date a real calendar YYYY-MM-DD within ±1 day of the tx
 *   - amounts within ±1 cent (integer cents)
 */

import type { ReceiptStatus } from '@/generated/prisma/client'
import { parseAmount } from '@/lib/amount'
import { day, lockRows } from '@/lib/domain/scope'
import { money, toCents, type Money } from '@/lib/money'
import { prisma } from '@/lib/prisma'

export interface AutoLinkCandidateTx {
  id: string
  amountCents: number // signed integer cents via toCents(tx.amount); debits < 0
  date: string // YYYY-MM-DD (UTC calendar day via day() from src/lib/domain/scope.ts)
  currency: string | null // normalized strict 3-letter ISO 4217 uppercase
}

export interface AutoLinkCandidateReceipt {
  id: string
  status: ReceiptStatus
  totalCents: number | null // strict positive integer cents; invalid/non-finite/<=0 => null
  date: string | null // strict calendar-valid YYYY-MM-DD only
  currency: string | null // normalized strict 3-letter ISO 4217 uppercase
}

export interface AutoLinkPair {
  receiptId: string
  transactionId: string
}

const ELIGIBLE_RECEIPT_STATUSES: readonly ReceiptStatus[] = ['NEEDS_REVIEW', 'READY']
const DAY_MS = 24 * 60 * 60 * 1000

function normalizeCurrency(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const currency = value.trim().toUpperCase()
  return /^[A-Z]{3}$/.test(currency) ? currency : null
}

function normalizeTotalCents(value: unknown): number | null {
  let parsed: number | null
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    parsed = value
  } else if (typeof value === 'string') {
    parsed = parseAmount(value, false)
  } else {
    return null
  }
  if (parsed === null || !Number.isFinite(parsed)) return null
  const cents = toCents(money(String(parsed)))
  if (!Number.isFinite(cents) || !Number.isSafeInteger(cents) || cents <= 0) return null
  return cents
}

function normalizeReceiptDate(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const parsed = new Date(`${value}T00:00:00.000Z`)
  if (Number.isNaN(parsed.getTime())) return null
  return parsed.toISOString().slice(0, 10) === value ? value : null
}

function utcDayMs(date: string): number {
  return Date.parse(`${date}T00:00:00.000Z`)
}

export function toAutoLinkCandidateReceipt(row: {
  id: string
  status: ReceiptStatus
  extractedData: unknown
}): AutoLinkCandidateReceipt {
  const data = row.extractedData !== null
    && typeof row.extractedData === 'object'
    && !Array.isArray(row.extractedData)
    ? row.extractedData as Record<string, unknown>
    : null
  return {
    id: row.id,
    status: row.status,
    totalCents: data ? normalizeTotalCents(data.total) : null,
    date: data ? normalizeReceiptDate(data.date) : null,
    currency: data ? normalizeCurrency(data.currency) : null,
  }
}

export function toAutoLinkCandidateTx(row: {
  id: string
  amount: Money | string | number
  date: Date
  currency: string | null
}): AutoLinkCandidateTx {
  return {
    id: row.id,
    amountCents: toCents(money(row.amount)),
    date: day(row.date),
    currency: normalizeCurrency(row.currency),
  }
}

/**
 * Pure bidirectional-uniqueness selector: keep a pair only when its
 * receipt and its transaction each have exactly one compatible partner.
 * Ambiguous candidates (two debits for one receipt, two receipts for one
 * debit, chains) therefore link zero pairs.
 *
 * Implementation is indexed, not pairwise: both sides are bucketed by
 * (currency, UTC day, absolute cents) with per-bucket counts and ids
 * capped at 2, and each side's degree is computed from the ≤9 neighbouring
 * buckets (day ±1 × cents ±1). Time and memory stay linear in the number
 * of candidates even for duplicate-heavy imports — no edge list is built.
 */
export function selectUniqueReceiptAutoLinks(
  transactions: readonly AutoLinkCandidateTx[],
  receipts: readonly AutoLinkCandidateReceipt[],
): AutoLinkPair[] {
  interface Prepared {
    id: string
    centsAbs: number
    ms: number
    currency: string
  }

  const preparedTxs: Prepared[] = []
  const seenTxIds = new Set<string>()
  for (const tx of transactions) {
    if (seenTxIds.has(tx.id)) continue
    seenTxIds.add(tx.id)
    if (!Number.isInteger(tx.amountCents) || tx.amountCents >= 0) continue
    const date = normalizeReceiptDate(tx.date)
    const currency = normalizeCurrency(tx.currency)
    if (!date || !currency) continue
    preparedTxs.push({ id: tx.id, centsAbs: Math.abs(tx.amountCents), ms: utcDayMs(date), currency })
  }

  const preparedReceipts: Prepared[] = []
  const seenReceiptIds = new Set<string>()
  for (const receipt of receipts) {
    if (seenReceiptIds.has(receipt.id)) continue
    seenReceiptIds.add(receipt.id)
    if (!ELIGIBLE_RECEIPT_STATUSES.includes(receipt.status)) continue
    if (receipt.totalCents === null || !Number.isInteger(receipt.totalCents) || receipt.totalCents <= 0) continue
    const date = normalizeReceiptDate(receipt.date)
    const currency = normalizeCurrency(receipt.currency)
    if (!date || !currency) continue
    preparedReceipts.push({ id: receipt.id, centsAbs: receipt.totalCents, ms: utcDayMs(date), currency })
  }

  interface Bucket {
    count: number // capped at 2: uniqueness only distinguishes 0 / 1 / many
    ids: string[] // first two ids, enough to name a sole neighbour
  }
  const bucketKey = (currency: string, ms: number, centsAbs: number) => `${currency}|${ms}|${centsAbs}`
  const buildIndex = (rows: readonly Prepared[]): Map<string, Bucket> => {
    const index = new Map<string, Bucket>()
    for (const row of rows) {
      const key = bucketKey(row.currency, row.ms, row.centsAbs)
      const bucket = index.get(key) ?? { count: 0, ids: [] }
      bucket.count = Math.min(2, bucket.count + 1)
      if (bucket.ids.length < 2) bucket.ids.push(row.id)
      index.set(key, bucket)
    }
    return index
  }
  const txIndex = buildIndex(preparedTxs)
  const receiptIndex = buildIndex(preparedReceipts)

  // Degree (capped at 2) and sole neighbour, if any, from the ≤9 buckets
  // within one day and one cent (same currency).
  const degreeAndSole = (row: Prepared, index: Map<string, Bucket>) => {
    let degree = 0
    const neighborIds: string[] = []
    for (const dayOffset of [-DAY_MS, 0, DAY_MS]) {
      for (const centsOffset of [-1, 0, 1]) {
        const centsAbs = row.centsAbs + centsOffset
        if (centsAbs <= 0) continue
        const bucket = index.get(bucketKey(row.currency, row.ms + dayOffset, centsAbs))
        if (!bucket) continue
        degree = Math.min(2, degree + bucket.count)
        neighborIds.push(...bucket.ids)
      }
    }
    return { degree, soleId: degree === 1 ? neighborIds[0] : undefined }
  }

  const receiptInfo = new Map(preparedReceipts.map(row => [row.id, degreeAndSole(row, txIndex)]))
  const txInfo = new Map(preparedTxs.map(row => [row.id, degreeAndSole(row, receiptIndex)]))

  const pairs: AutoLinkPair[] = []
  for (const receipt of preparedReceipts) {
    const info = receiptInfo.get(receipt.id)
    if (!info || info.degree !== 1 || !info.soleId) continue
    const txSide = txInfo.get(info.soleId)
    if (txSide?.degree === 1 && txSide.soleId === receipt.id) {
      pairs.push({ receiptId: receipt.id, transactionId: info.soleId })
    }
  }
  return pairs.sort((a, b) => a.transactionId === b.transactionId
    ? (a.receiptId < b.receiptId ? -1 : a.receiptId > b.receiptId ? 1 : 0)
    : (a.transactionId < b.transactionId ? -1 : 1))
}

/**
 * Race-safe commit of selected pairs, one `$transaction` per pair in
 * `transactionId` order: lock the target Transaction row, re-verify no
 * receipt is linked to it yet, then conditionally link the still-unlinked
 * eligible receipt. A concurrent manual link (or a concurrent auto-link
 * onto the same transaction) therefore always wins over this write, and
 * historical/manual links are never overwritten. Pairs that lose the race
 * are skipped, never thrown.
 */
export async function applyAutoLinkPairs(
  userId: string,
  pairs: readonly AutoLinkPair[],
): Promise<AutoLinkPair[]> {
  const sorted = [...pairs].sort((a, b) => a.transactionId === b.transactionId
    ? (a.receiptId < b.receiptId ? -1 : a.receiptId > b.receiptId ? 1 : 0)
    : (a.transactionId < b.transactionId ? -1 : 1))
  const applied: AutoLinkPair[] = []
  for (const pair of sorted) {
    try {
      const linked = await prisma.$transaction(async tx => {
        await lockRows(tx, userId, [pair.transactionId])
        const existingCount = await tx.receipt.count({ where: { transactionId: pair.transactionId } })
        if (existingCount !== 0) return false
        const result = await tx.receipt.updateMany({
          where: {
            id: pair.receiptId,
            userId,
            transactionId: null,
            status: { in: [...ELIGIBLE_RECEIPT_STATUSES] },
          },
          data: { transactionId: pair.transactionId },
        })
        return result.count === 1
      })
      if (linked) applied.push(pair)
    } catch {
      // Lost race or row gone: skip the pair silently. Never log raw
      // receipt/transaction IDs or database errors from this path.
      continue
    }
  }
  return applied
}

export interface UniqueAutoLinkRunInput {
  /** Writes are restricted to selected pairs touching these transaction IDs. */
  targetTransactionIds?: readonly string[]
  /** Writes are restricted to selected pairs touching these receipt IDs. */
  targetReceiptIds?: readonly string[]
  /** Inclusive YYYY-MM-DD range the targets span. DB envelope: ±2 days for transaction targets, ±1 day for receipt targets. */
  rangeStart: string
  rangeEnd: string
}

/**
 * Load the full eligible universe (all unlinked eligible receipts for the
 * user — receipt dates live in JSON, so date filtering stays in memory —
 * and all unlinked eligible transactions inside the envelope around the
 * target range), select bidirectional-unique pairs over that universe,
 * restrict writes to pairs touching the caller's targets, and commit
 * race-safely.
 *
 * Envelope width differs by target kind because transactions are
 * date-bounded in the DB while receipts are not:
 *   - Receipt targets: ±1 day is exact. Every compatible transaction is
 *     within one day of the target receipt, and every receipt (hence each
 *     candidate transaction's degree) is loaded regardless of date.
 *   - Transaction targets: ±2 days is required. A competing transaction
 *     need only be within one day of a receipt that is itself within one
 *     day of the target transaction — e.g. target Jan 1, receipt Jan 2,
 *     existing debit Jan 3. A ±1 envelope would miss the Jan 3 debit and
 *     wrongly link the Jan 1 pair as "unique".
 */
export async function runUniqueReceiptAutoLinks(
  userId: string,
  input: UniqueAutoLinkRunInput,
): Promise<AutoLinkPair[]> {
  const rangeStart = normalizeReceiptDate(input.rangeStart)
  const rangeEnd = normalizeReceiptDate(input.rangeEnd)
  if (!rangeStart || !rangeEnd || rangeEnd < rangeStart) return []

  const expansionDays = (input.targetTransactionIds?.length ?? 0) > 0 ? 2 : 1
  const envelopeStart = new Date(utcDayMs(rangeStart) - expansionDays * DAY_MS)
  const envelopeEndExclusive = new Date(utcDayMs(rangeEnd) + (expansionDays + 1) * DAY_MS)

  const [transactionRows, receiptRows] = await Promise.all([
    prisma.transaction.findMany({
      where: {
        account: { userId },
        receipts: { none: {} },
        date: { gte: envelopeStart, lt: envelopeEndExclusive },
      },
      select: {
        id: true,
        amount: true,
        date: true,
        account: { select: { currency: true } },
      },
    }),
    prisma.receipt.findMany({
      where: {
        userId,
        transactionId: null,
        status: { in: [...ELIGIBLE_RECEIPT_STATUSES] },
      },
      select: { id: true, status: true, extractedData: true },
    }),
  ])

  const transactions = transactionRows.map(row => toAutoLinkCandidateTx({
    id: row.id,
    amount: row.amount,
    date: row.date,
    currency: row.account.currency,
  }))
  const receipts = receiptRows.map(toAutoLinkCandidateReceipt)
  const selected = selectUniqueReceiptAutoLinks(transactions, receipts)

  const targetTxIds = new Set(input.targetTransactionIds ?? [])
  const targetReceiptIds = new Set(input.targetReceiptIds ?? [])
  const targeted = selected.filter(pair =>
    targetTxIds.has(pair.transactionId) || targetReceiptIds.has(pair.receiptId))
  if (targeted.length === 0) return []
  return applyAutoLinkPairs(userId, targeted)
}

export async function matchReceiptTransactions(userId: string, newTxIds: string[]): Promise<void> {
  if (newTxIds.length === 0) return

  const fresh = await prisma.transaction.findMany({
    where: {
      id: { in: newTxIds },
      account: { userId },
      receipts: { none: {} },
    },
    select: { id: true, date: true },
  })
  if (fresh.length === 0) return

  const days = fresh.map(tx => day(tx.date)).sort()
  await runUniqueReceiptAutoLinks(userId, {
    targetTransactionIds: newTxIds,
    rangeStart: days[0],
    rangeEnd: days[days.length - 1],
  })
}
