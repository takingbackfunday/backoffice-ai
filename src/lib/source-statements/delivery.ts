import type { Tx } from '@/lib/domain/scope'
import { DomainError, missing } from '@/lib/domain/errors'
import { money, sum } from '@/lib/money'
import { captureSourceFile, type CaptureInput } from './capture'
import { refreshPreview, type SourceDelivery } from './manifest'

type Row = CaptureInput['rows'][number]
type InputRow = Omit<Row, 'decision' | 'occurrence'> & {
  occurrence?: number
  existingCount?: number
  skip?: boolean
  includeOverlap?: boolean
}
type Candidate = InputRow & { isDuplicate: boolean; existingCount: number }
type Replacement = NonNullable<CaptureInput['replacement']>
export type FileStats = {
  filename: string; imported: number; duplicates: number; excluded: number; locked: number
  sourceBatchId?: string
}

// A retry is a read of the whole immutable delivery, never another pass through
// dedup. The versioned digest suffix preserves two non-ledger response counts
// that cannot be inferred from current rules or account state.
export async function previousDelivery(tx: Tx, delivery: SourceDelivery, files: { filename: string; rows: InputRow[] }[]) {
  const batches = await tx.sourceStatementBatch.findMany({
    where: { accountId: delivery.accountId, deliveryId: delivery.files[0].deliveryId },
    orderBy: { fileIndex: 'asc' },
    select: { id: true, fileIndex: true, fileCount: true, requestDigest: true, importBatchId: true,
      insertedCount: true, matchedExistingCount: true, ambiguousCount: true, excludedCount: true, lockedCount: true },
  })
  if (!batches.length) return null
  if (batches.length !== files.length) throw refreshPreview()
  let overlapAmbiguous = 0, skippedAssignmentRuleCount = 0
  const lockedDates: string[] = []
  const perFile = batches.map((batch, index) => {
    const [version, digest, overlaps, skipped, ...other] = batch.requestDigest.split(':')
    if (version !== 'v1' || digest !== delivery.requestDigest || other.length || !/^\d+$/.test(overlaps ?? '') ||
        !/^\d+$/.test(skipped ?? '') || batch.fileIndex !== index || batch.fileCount !== files.length ||
        batch.insertedCount == null || batch.matchedExistingCount == null || batch.excludedCount == null ||
        batch.ambiguousCount == null || batch.lockedCount == null) throw refreshPreview()
    overlapAmbiguous += Number(overlaps)
    skippedAssignmentRuleCount += Number(skipped)
    // A lock covers a date prefix; never use today's lock for yesterday's receipt.
    if (batch.lockedCount) lockedDates.push(...files[index].rows.map(r => r.date.slice(0, 10)).sort().slice(0, batch.lockedCount))
    return {
      filename: files[index].filename, sourceBatchId: batch.id, imported: batch.insertedCount,
      duplicates: batch.matchedExistingCount + batch.ambiguousCount, excluded: batch.excludedCount, locked: batch.lockedCount,
    }
  })
  lockedDates.sort()
  return {
    perFile, overlapAmbiguous, skippedAssignmentRuleCount, replayed: true,
    batchIds: batches.flatMap(b => b.importBatchId ? [b.importBatchId] : []), allImportedIds: [] as string[],
    totalImported: perFile.reduce((n, f) => n + f.imported, 0),
    totalSkipped: perFile.reduce((n, f) => n + f.duplicates + f.excluded, 0),
    lockedRows: { count: lockedDates.length, firstDate: lockedDates[0] ?? null, lastDate: lockedDates.at(-1) ?? null },
  }
}

// The import loop returns allocated hashes in selection order. Do not use
// preview occurrences as storage slots, or "skip" as a proxy for exclusion.
export function sourceDecisions(rows: InputRow[], through: string | null, candidates: Candidate[],
  allocated: { duplicateHash: string }[], checkExisting: boolean, replacement?: Replacement): Row[] {
  let candidateIndex = 0, insertIndex = 0
  const decisions = rows.map((row): Row => {
    const fact = { date: row.date.slice(0, 10), amount: row.amount, description: row.description,
      duplicateHash: row.duplicateHash, occurrence: row.occurrence ?? 0 }
    if (through && row.date.slice(0, 10) <= through) {
      if (checkExisting || replacement) throw refreshPreview()
      return { ...fact, decision: 'locked' }
    }
    const current = candidates[candidateIndex++]
    if (!current || row.existingCount !== current.existingCount || row.duplicateHash !== current.duplicateHash) throw refreshPreview()
    if (current.isDuplicate) return { ...fact, decision: 'duplicate' }
    if (checkExisting) throw refreshPreview()
    if (replacement) return { ...fact, decision: 'source_only' }
    if (row.skip || (current.existingCount > 0 && !row.includeOverlap)) return { ...fact, decision: 'excluded' }
    return { ...fact, decision: 'inserted', allocatedHash: allocated[insertIndex++]?.duplicateHash }
  })
  if (insertIndex !== allocated.length || candidateIndex !== candidates.length) throw refreshPreview()
  return decisions
}

export async function saveEvidence(tx: Tx, delivery: SourceDelivery, fileIndex: number,
  rows: Row[], importBatchId: string | null, overlaps: number, skippedRules: number, replacement?: Replacement) {
  const file = delivery.files[fileIndex]
  try {
    return await captureSourceFile(tx, {
      accountId: delivery.accountId, currency: delivery.currency, deliveryId: file.deliveryId,
      fileIndex, fileCount: file.fileCount, parserVersion: file.parserVersion, evidenceDigest: file.evidenceDigest,
      requestDigest: `v1:${delivery.requestDigest}:${overlaps}:${skippedRules}`,
      extraction: file.extraction, rows, importBatchId, replacement,
    })
  } catch {
    // Prisma errors may include submitted data. Never propagate those into logs.
    throw new DomainError('The statement could not be saved. Refresh the preview and try again.', 409, 'SOURCE_CAPTURE_FAILED')
  }
}

// Correction is a separate, evidence-only transaction branch. The account
// lock serializes competing replacements and protects the predecessor from
// operator purge. No import batch, profile, jobs or ledger writes here.
export async function replaceEvidence(tx: Tx, delivery: SourceDelivery, replacement: Replacement,
  file: { filename: string; rows: InputRow[] }, through: string | null, candidates: Candidate[]) {
  const { extraction: facts } = delivery.files[0]
  const rows = sourceDecisions(file.rows, through, candidates, [], false, replacement)
  if (!rows.length || !facts.extractionVerified || facts.unreadableCount || facts.inputCount !== rows.length) throw refreshPreview()
  const prior = await tx.sourceStatementBatch.findFirst({
    where: { id: replacement.supersedesBatchId, accountId: delivery.accountId },
    select: { currency: true, basis: true, declaredPeriodStart: true, declaredPeriodEnd: true,
      supersededBy: { select: { id: true } } },
  })
  if (!prior) throw missing()
  const dates = rows.map(r => r.date.slice(0, 10)).sort()
  const { declaredPeriodStart: start, declaredPeriodEnd: end } = facts
  if (prior.supersededBy || prior.currency !== delivery.currency || !!start !== !!end ||
      !!prior.declaredPeriodStart !== !!prior.declaredPeriodEnd) throw refreshPreview()
  if (start && end) {
    if (prior.basis !== 'DECLARED_PERIOD' || start !== prior.declaredPeriodStart?.toISOString().slice(0, 10) ||
        end !== prior.declaredPeriodEnd?.toISOString().slice(0, 10) || dates[0] < start || dates[dates.length - 1] > end) throw refreshPreview()
  } else {
    const span = await tx.sourceStatementLine.aggregate({
      where: { accountId: delivery.accountId, batchId: replacement.supersedesBatchId },
      _min: { date: true }, _max: { date: true },
    })
    if (prior.basis !== 'OBSERVED_SPAN' || dates[0] !== span._min.date?.toISOString().slice(0, 10) ||
        dates.at(-1) !== span._max.date?.toISOString().slice(0, 10)) throw refreshPreview()
  }
  const credits = sum(rows.filter(r => r.amount > 0).map(r => r.amount))
  const debits = sum(rows.filter(r => r.amount < 0).map(r => r.amount))
  if ((facts.declaredCredits != null && !credits.eq(facts.declaredCredits)) ||
      (facts.declaredDebits != null && !debits.abs().eq(money(facts.declaredDebits).abs())) ||
      (facts.declaredOpeningBalance != null && facts.declaredClosingBalance != null &&
        !money(facts.declaredOpeningBalance).plus(credits).plus(debits).eq(facts.declaredClosingBalance))) throw refreshPreview()
  const sourceBatchId = await saveEvidence(tx, delivery, 0, rows, null, 0, 0, replacement)
  const duplicates = rows.filter(row => row.decision === 'duplicate').length
  return {
    perFile: [{ filename: file.filename, sourceBatchId, imported: 0, duplicates, excluded: 0, locked: 0 }],
    totalImported: 0, totalSkipped: duplicates, batchIds: [], allImportedIds: [], replayed: false,
    lockedRows: { count: 0, firstDate: null, lastDate: null }, overlapAmbiguous: 0, skippedAssignmentRuleCount: 0,
  }
}
