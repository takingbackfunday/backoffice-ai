import type { Prisma } from '@/generated/prisma/client'
import { buildDuplicateHash, importBaseKey } from '@/lib/dedup'
import { fmtMoney, money } from '@/lib/money'
import {
  deriveCompleteness, SOURCE_STATEMENT_REASON_CODES,
  type SourceOutcomeCounts, type SourceStatementReasonCode,
} from './policy'

// F2 capture (SDD §§4–5): one batch + lines in the caller's tx. Caller owns
// lock/manifest/decisions/allocation and replacement eligibility (predecessor
// existence, successor, same scope); DB FKs/unique enforce the latter two.
// CSV-only (sourceKind 'csv'); unknown counts stay null, never zero.
// ordinals[i] is rows[i]'s ordinal; locked rows are count-only, unvalidated.

export type CaptureDecision = 'locked' | 'duplicate' | 'excluded' | 'inserted' | 'source_only'

export interface CaptureRow {
  date: string; amount: number; description: string; duplicateHash: string
  occurrence: number; decision: CaptureDecision; allocatedHash?: string
}

export interface CaptureExtraction {
  inputCount: number; unreadableCount: number | null; extractionVerified: boolean; ordinals: number[]
  declaredPeriodStart: string | null; declaredPeriodEnd: string | null
  declaredOpeningBalance: number | null; declaredClosingBalance: number | null
  declaredCredits: number | null; declaredDebits: number | null; declaredCurrency: string | null
}

export interface CaptureReplacement {
  supersedesBatchId: string; reasonCode: SourceStatementReasonCode
}

export interface CaptureInput {
  accountId: string; currency: string; deliveryId: string; fileIndex: number; fileCount: number
  requestDigest: string; evidenceDigest: string; parserVersion: string; importBatchId: string | null
  extraction: CaptureExtraction; rows: CaptureRow[]; replacement?: CaptureReplacement
}

type Candidate = { id: string; duplicateHash: string; importBatchId: string | null }
type Prepared = { date: Date; amount: string } | null

const DECISIONS = new Set<string>(['locked', 'duplicate', 'excluded', 'inserted', 'source_only'])
const MAX_SCALED = money('1000000000000')

function fail(code: string): never { throw new Error(`SOURCE_STATEMENT_CAPTURE:${code}`) }

function nonEmpty(value: string, code: string): string {
  if (typeof value !== 'string' || value.trim() === '') fail(code)
  return value.trim()
}

function parseDate(value: string, code: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(code)
  const date = new Date(`${value}T00:00:00.000Z`)
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) fail(code)
  return date
}

function moneyStr(value: number, code: string): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(code)
  const amount = money(value)
  if (amount.decimalPlaces() > 2 || amount.abs().gte(MAX_SCALED)) fail(code)
  return fmtMoney(amount)
}

const optMoney = (value: number | null, code: string) =>
  value === null || value === undefined ? null : moneyStr(value, code)

export async function captureSourceFile(tx: Prisma.TransactionClient, input: CaptureInput): Promise<string> {
  const accountId = nonEmpty(input.accountId, 'ACCOUNT_ID')
  const currency = nonEmpty(input.currency, 'CURRENCY')
  const deliveryId = nonEmpty(input.deliveryId, 'DELIVERY_ID')
  const requestDigest = nonEmpty(input.requestDigest, 'REQUEST_DIGEST')
  const evidenceDigest = nonEmpty(input.evidenceDigest, 'EVIDENCE_DIGEST')
  const parserVersion = nonEmpty(input.parserVersion, 'PARSER_VERSION')
  if (!Number.isInteger(input.fileCount) || input.fileCount < 1) fail('FILE_COUNT')
  if (!Number.isInteger(input.fileIndex) || input.fileIndex < 0 || input.fileIndex >= input.fileCount) fail('FILE_INDEX')
  const importBatchId = input.importBatchId ?? null
  if (importBatchId !== null) nonEmpty(importBatchId, 'IMPORT_BATCH_ID')

  const ex = input.extraction
  if (!ex || typeof ex.extractionVerified !== 'boolean') fail('EXTRACTION')
  if (!Number.isInteger(ex.inputCount) || ex.inputCount < 0) fail('INPUT_COUNT')
  const declaredCurrency = ex.declaredCurrency ? nonEmpty(ex.declaredCurrency, 'DECLARED_CURRENCY') : null
  if (declaredCurrency && declaredCurrency.toUpperCase() !== currency.toUpperCase()) fail('DECLARED_CURRENCY_CONFLICT')
  const startText = ex.declaredPeriodStart || null
  const endText = ex.declaredPeriodEnd || null
  const periodStart = startText ? parseDate(startText, 'DECLARED_PERIOD_START') : null
  const periodEnd = endText ? parseDate(endText, 'DECLARED_PERIOD_END') : null
  if (startText && endText && endText < startText) fail('DECLARED_PERIOD_ORDER')
  const oneSidedPeriod = Boolean(startText) !== Boolean(endText)
  const opening = optMoney(ex.declaredOpeningBalance, 'DECLARED_OPENING_PRECISION')
  const closing = optMoney(ex.declaredClosingBalance, 'DECLARED_CLOSING_PRECISION')
  const credits = optMoney(ex.declaredCredits, 'DECLARED_CREDITS_PRECISION')
  const debits = optMoney(ex.declaredDebits, 'DECLARED_DEBITS_PRECISION')

  const replacement = input.replacement ?? null
  if (replacement) {
    nonEmpty(replacement.supersedesBatchId, 'SUPERSEDES_BATCH_ID')
    if (!(SOURCE_STATEMENT_REASON_CODES as readonly string[]).includes(replacement.reasonCode)) fail('REASON_CODE')
    if (importBatchId !== null) fail('REPLACEMENT_IMPORT_BATCH_FORBIDDEN')
  }

  const rows = input.rows
  if (!Array.isArray(rows) || ex.ordinals.length !== rows.length) fail('ORDINALS_LENGTH')
  if (ex.ordinals.some((o, i) => !Number.isInteger(o) || o < 0 || o >= ex.inputCount ||
      (i > 0 && o <= ex.ordinals[i - 1]))) fail('ORDINALS')

  const prepared: Prepared[] = []
  const groupKeys: (string | null)[] = []
  const seenHashOccurrence = new Set<string>()
  const allocatedSeen = new Set<string>()
  let insertedDecisions = 0
  for (const row of rows) {
    if (!DECISIONS.has(row.decision)) fail('ROW_DECISION')
    if (replacement && row.decision !== 'duplicate' && row.decision !== 'source_only') fail('REPLACEMENT_DECISION_FORBIDDEN')
    if (!replacement && row.decision === 'source_only') fail('SOURCE_ONLY_CORRECTION_ONLY')
    if (row.decision === 'locked') { prepared.push(null); groupKeys.push(null); continue }
    if (typeof row.description !== 'string') fail('ROW_DESCRIPTION')
    if (!Number.isInteger(row.occurrence) || row.occurrence < 0) fail('ROW_OCCURRENCE')
    const allocated = row.allocatedHash?.trim() ?? ''
    if (row.decision === 'inserted') {
      if (!allocated || allocatedSeen.has(allocated)) fail('INSERTED_ALLOCATED_HASH')
      allocatedSeen.add(allocated)
      insertedDecisions++
    } else if (allocated) fail('ALLOCATED_HASH_ONLY_FOR_INSERTED')
    prepared.push({ date: parseDate(row.date, 'ROW_DATE'), amount: moneyStr(row.amount, 'ROW_AMOUNT_PRECISION') })
    const key = `${nonEmpty(row.duplicateHash, 'ROW_HASH')}\u0000${row.occurrence}`
    if (seenHashOccurrence.has(key)) fail('ROW_HASH_OCCURRENCE_DUPLICATE')
    seenHashOccurrence.add(key)
    groupKeys.push(importBaseKey(accountId, row))
  }

  // Identical-fact groups (same base key) and their requested-occurrence
  // hashes, recomputed from the input rows' true facts via buildDuplicateHash.
  const groups = new Map<string, number[]>()
  groupKeys.forEach((key, i) => {
    if (!key) return
    const group = groups.get(key)
    if (group) group.push(i)
    else groups.set(key, [i])
  })
  const groupHashes = new Map<string, string[]>()
  for (const [key, idxs] of groups) {
    const first = rows[idxs[0]]
    const occurrences = [...new Set(idxs.map(i => rows[i].occurrence))]
    groupHashes.set(key, occurrences.map(occurrence =>
      buildDuplicateHash({ accountId, date: first.date, amount: String(first.amount), description: first.description, occurrence })))
  }

  const hashesNeeded = new Set<string>([
    ...rows.filter(r => r.decision === 'inserted').map(r => r.allocatedHash?.trim() ?? ''),
    ...rows.filter(r => r.decision === 'duplicate' || r.decision === 'source_only').map(r => r.duplicateHash.trim()),
    ...[...groupHashes.values()].flat(),
  ])
  hashesNeeded.delete('')
  const byHash = new Map<string, Candidate[]>()
  const hashList = [...hashesNeeded]
  for (let i = 0; i < hashList.length; i += 5000) {
    const found = await tx.transaction.findMany({
      where: { accountId, duplicateHash: { in: hashList.slice(i, i + 5000) } },
      select: { id: true, duplicateHash: true, importBatchId: true },
    })
    for (const c of found) byHash.set(c.duplicateHash, [...(byHash.get(c.duplicateHash) ?? []), c])
  }

  const resolved: (string | null)[] = rows.map(() => null)
  const claimed = new Set<string>()
  const duplicateGroupOf = new Map<string, string>()
  const isNewInsert = (c: Candidate) => importBatchId !== null && c.importBatchId === importBatchId

  if (insertedDecisions > 0 && importBatchId === null) fail('INSERTED_WITHOUT_IMPORT_BATCH')
  for (const [i, row] of rows.entries()) {
    if (row.decision !== 'inserted') continue
    const candidates = (byHash.get(row.allocatedHash?.trim() ?? '') ?? []).filter(c => c.importBatchId === importBatchId)
    if (candidates.length !== 1 || claimed.has(candidates[0].id)) fail(`INSERTED_SHORTFALL:${ex.ordinals[i]}`)
    claimed.add(candidates[0].id)
    resolved[i] = candidates[0].id
  }

  let matchedExisting = 0
  let ambiguous = 0
  const bindDuplicate = (i: number, candidate: Candidate) => {
    claimed.add(candidate.id)
    duplicateGroupOf.set(candidate.id, groupKeys[i] ?? '')
    resolved[i] = candidate.id
    matchedExisting++
  }
  for (const [i, row] of rows.entries()) {
    if (row.decision !== 'duplicate') continue
    const candidates = byHash.get(row.duplicateHash.trim()) ?? []
    const candidate = candidates.length === 1 ? candidates[0] : null
    if (!candidate || isNewInsert(candidate) || claimed.has(candidate.id)) { ambiguous++; continue }
    bindDuplicate(i, candidate)
  }
  // Occurrence-hole pass: same group only, exactly one unmatched duplicate
  // and exactly one other unclaimed old hash among requested occurrences.
  for (const [key, idxs] of groups) {
    const unmatched = idxs.filter(i => rows[i].decision === 'duplicate' && resolved[i] === null)
    if (unmatched.length !== 1) continue
    const others = new Map<string, Candidate>()
    for (const c of (groupHashes.get(key) ?? []).flatMap(h => byHash.get(h) ?? [])) {
      if (!isNewInsert(c) && !claimed.has(c.id)) others.set(c.id, c)
    }
    if (others.size === 1) { ambiguous--; bindDuplicate(unmatched[0], [...others.values()][0]) }
  }

  if (replacement) for (const [i, row] of rows.entries()) {
    if (row.decision !== 'source_only') continue
    if ((byHash.get(row.duplicateHash.trim()) ?? []).some(c => duplicateGroupOf.get(c.id) !== groupKeys[i])) {
      fail('REPLACEMENT_SOURCE_ONLY_EXISTS')
    }
  }

  const n = (d: CaptureDecision) => rows.filter(r => r.decision === d).length
  const knownUnreadable = typeof ex.unreadableCount === 'number' && Number.isInteger(ex.unreadableCount) && ex.unreadableCount >= 0
    ? ex.unreadableCount : null
  const trusted = ex.extractionVerified && knownUnreadable !== null
  const gap = trusted ? ex.inputCount - rows.length - knownUnreadable : -1
  const counts: SourceOutcomeCounts = {
    inserted: insertedDecisions, matchedExisting, sourceOnly: n('source_only'), excluded: n('excluded'),
    locked: n('locked'), unreadable: trusted ? knownUnreadable : null,
    rejected: trusted && gap >= 0 ? gap : null, ambiguous,
  }
  let completeness = deriveCompleteness({ sourceKind: 'csv', extractionVerified: ex.extractionVerified, inputCount: ex.inputCount, counts })
  const outsideDeclared = rows.some((r, i) => prepared[i] !== null &&
    ((startText && r.date < startText) || (endText && r.date > endText)))
  if (completeness === 'COMPLETE' && (oneSidedPeriod || outsideDeclared)) completeness = 'UNKNOWN'
  if (replacement && (ambiguous > 0 || completeness !== 'COMPLETE')) fail('REPLACEMENT_INCOMPLETE_FORBIDDEN')

  const basis = startText && endText ? 'DECLARED_PERIOD' : prepared.some(Boolean) ? 'OBSERVED_SPAN' : 'UNKNOWN'
  const batch = await tx.sourceStatementBatch.create({
    data: {
      accountId, deliveryId, fileIndex: input.fileIndex, fileCount: input.fileCount, requestDigest,
      evidenceDigest, parserVersion, inputCount: ex.inputCount, basis, completeness,
      declaredPeriodStart: periodStart, declaredPeriodEnd: periodEnd,
      declaredOpeningBalance: opening, hasDeclaredOpeningBalance: opening !== null,
      declaredClosingBalance: closing, hasDeclaredClosingBalance: closing !== null,
      declaredCredits: credits, hasDeclaredCredits: credits !== null,
      declaredDebits: debits, hasDeclaredDebits: debits !== null,
      currency, currencyBasis: declaredCurrency ? 'DECLARED' : 'ACCOUNT',
      insertedCount: counts.inserted, matchedExistingCount: counts.matchedExisting, sourceOnlyCount: counts.sourceOnly,
      excludedCount: counts.excluded, lockedCount: counts.locked, unreadableCount: counts.unreadable,
      rejectedCount: counts.rejected, ambiguousCount: counts.ambiguous, importBatchId,
      supersedesBatchId: replacement?.supersedesBatchId ?? null, reasonCode: replacement?.reasonCode ?? null,
    },
    select: { id: true },
  })

  const lines: Prisma.SourceStatementLineCreateManyInput[] = []
  for (const [i, row] of rows.entries()) {
    const p = prepared[i]
    if (!p) continue
    const outcome = row.decision === 'inserted' ? 'INSERTED'
      : row.decision === 'duplicate' ? (resolved[i] ? 'MATCHED_EXISTING' : 'AMBIGUOUS_PENDING')
      : row.decision === 'excluded' ? 'EXCLUDED_OWNER' : 'SOURCE_ONLY'
    lines.push({
      batchId: batch.id, accountId, sourceOrdinal: ex.ordinals[i], date: p.date, amount: p.amount, currency,
      descriptionOriginal: row.description.replace(/\p{Cc}/gu, ''), bankHash: row.duplicateHash.trim(), occurrence: row.occurrence,
      transactionId: resolved[i], outcome, reasonCode: null,
    })
  }
  if (lines.length > 0) {
    const { count } = await tx.sourceStatementLine.createMany({ data: lines })
    if (count !== lines.length) fail('LINE_COUNT_SHORTFALL')
  }
  return batch.id
}
