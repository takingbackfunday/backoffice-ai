/**
 * Forward-only evidence on cash-basis EXPENSE classified lines (H1, PRD §7).
 *
 * Pure and deterministic: attaches owner-checked loader evidence only to
 * `EXPENSE` lines and withholds parent fields and shared document links whenever
 * the parent bank entry's splits are not wholly inside the same expense group.
 * Rows without evidence input are left untouched, so stored/legacy snapshot
 * payloads and byte-pinned exports remain unchanged. No I/O, no live backfill.
 */

import type { ClassifiedLine, ClassifiedLineEvidence, StatementRowInput } from './types'

export function withheldLineEvidence(): ClassifiedLineEvidence {
  return {
    description: null,
    payee: null,
    receiptIds: [],
    billId: null,
    billNumber: null,
    workOrderId: null,
    partialScope: true,
  }
}

function fullLineEvidence(row: StatementRowInput): ClassifiedLineEvidence {
  const input = row.evidence ?? {}
  const billId = input.billId ?? null
  return {
    description: row.description,
    payee: input.payee ? { id: input.payee.id, name: input.payee.name } : null,
    receiptIds: [...new Set(input.receiptIds ?? [])].sort(),
    billId,
    billNumber: billId ? input.billNumber ?? null : null,
    workOrderId: billId ? input.workOrderId ?? null : null,
  }
}

function isPartialSplitScope(
  line: ClassifiedLine,
  row: StatementRowInput,
  inputRows: readonly StatementRowInput[],
  parentLines: readonly ClassifiedLine[],
): boolean {
  const expectedSplits = row.evidence?.parentSplitCount ?? 0
  if (row.allocationIgnoresSplits || (expectedSplits > 0 && line.splitId == null)) return true
  // Allocations can also divide a parent with no formal ledger splits.
  if (parentLines.some(other => other.bucket !== 'EXPENSE' || other.groupId !== line.groupId)) return true
  if (line.splitId == null) return false
  const distinctSplits = new Set(inputRows.map(input => input.splitId))
  const inputComplete = expectedSplits > 0
    && inputRows.length === expectedSplits
    && distinctSplits.size === expectedSplits
    && inputRows.every(input => input.splitId != null)
  return !inputComplete
}

/**
 * Mutates `lines` in place by setting `evidence` on EXPENSE lines only, and only
 * where the matching input row carried loader evidence. Safe to call for all
 * previews because fixtures without `row.evidence` are a no-op.
 */
export function applyExpenseLineEvidence(lines: ClassifiedLine[], rows: readonly StatementRowInput[]): void {
  if (!rows.some(row => row.evidence)) return
  const inputByTx = new Map<string, StatementRowInput[]>()
  for (const row of rows) {
    const list = inputByTx.get(row.transactionId) ?? []
    list.push(row)
    inputByTx.set(row.transactionId, list)
  }
  const rowByLineKey = new Map(rows.map(row => [JSON.stringify([row.transactionId, row.splitId]), row]))
  const linesByTx = new Map<string, ClassifiedLine[]>()
  for (const line of lines) {
    const list = linesByTx.get(line.transactionId) ?? []
    list.push(line)
    linesByTx.set(line.transactionId, list)
  }

  for (const line of lines) {
    if (line.bucket !== 'EXPENSE') continue
    const row = rowByLineKey.get(JSON.stringify([line.transactionId, line.splitId]))
    if (!row?.evidence) continue
    const partial = isPartialSplitScope(line, row, inputByTx.get(row.transactionId) ?? [], linesByTx.get(row.transactionId) ?? [])
    line.evidence = partial ? withheldLineEvidence() : fullLineEvidence(row)
  }
}

/**
 * Drill-down guard: given the full classified list for an entry and a
 * narrower selection (e.g. filtered to one category or split), withhold parent
 * fields and shared document links on any line whose parent entry is no longer
 * wholly represented. Input objects are never mutated; the order of
 * `selectedLines` is preserved. Non-expense lines simply pass through.
 */
export function withholdOutOfScopeSplitEvidence(
  allLines: readonly ClassifiedLine[],
  selectedLines: readonly ClassifiedLine[],
): ClassifiedLine[] {
  const totalByTx = new Map<string, number>()
  for (const line of allLines) totalByTx.set(line.transactionId, (totalByTx.get(line.transactionId) ?? 0) + 1)
  const selectedByTx = new Map<string, number>()
  for (const line of selectedLines) selectedByTx.set(line.transactionId, (selectedByTx.get(line.transactionId) ?? 0) + 1)

  return selectedLines.map(line => {
    if (!line.evidence) return line
    const alreadyWithheld = line.evidence.partialScope === true
    const splitDropped = selectedByTx.get(line.transactionId) !== totalByTx.get(line.transactionId)
    if (!alreadyWithheld && !splitDropped) return line
    return { ...line, evidence: withheldLineEvidence() }
  })
}
