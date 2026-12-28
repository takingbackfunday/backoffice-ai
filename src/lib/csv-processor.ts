import { buildDuplicateHash } from './dedup'
import { detectDateFormat, parseDateWithFormat, parseDateFallback, parseDateStructured, isKnownDateFormat } from './date-format'
import { analyzeCsv, repairRow, findStatementTotals, findStatementPeriod, MAX_HEADER_SCAN, profileColumnNames, type RepairContext } from './csv-structure'
import { parseAmount, resolveSplitAmount } from './amount'
import {
  amountHasUnsupportedPrecision,
  extractDeclaredFacts,
  hasClearAmountFormat,
  isDateValueUnambiguous,
  type CsvExtraction,
} from './source-statements/extraction'

export { parseAmount } from './amount'

export type AmountMode = 'single' | 'split'

export interface CsvMapping {
  dateCol: string
  descCol: string
  /** Absent = 'single' for compatibility with existing profiles. */
  amountMode?: AmountMode
  /** Required in single mode. */
  amountCol?: string
  /** Required in split mode: money out. */
  debitCol?: string
  /** Required in split mode: money in. */
  creditCol?: string
  /** Optional — when absent, the format is auto-detected from the column's values (see date-format.ts). */
  dateFormat?: string
  amountSign: 'normal' | 'inverted'
  notesCol?: string
}

export function isSplitMapping(mapping: Partial<CsvMapping>): boolean {
  return mapping.amountMode === 'split'
}

/** True when every column required for the selected amount format is mapped. */
export function isMappingComplete(mapping: Partial<CsvMapping>): boolean {
  if (!mapping.dateCol || !mapping.descCol) return false
  if (isSplitMapping(mapping)) {
    return !!mapping.debitCol && !!mapping.creditCol && mapping.debitCol !== mapping.creditCol
  }
  return !!mapping.amountCol
}

export interface NormalizedRow {
  date: Date
  amount: number
  description: string
  notes?: string
  rawData: Record<string, string>
  duplicateHash: string
  /** 0-based index among identical rows (same account/date/amount/description) within this file. */
  occurrence: number
}

/** Cross-check of parsed sums against totals declared in a statement preamble. */
export interface Reconciliation {
  expectedCredits: number | null
  expectedDebits: number | null
  actualCredits: number
  actualDebits: number
  /** null when the statement declared no corresponding total. */
  creditsMatch: boolean | null
  debitsMatch: boolean | null
  matched: boolean
}

/**
 * Statement-header evidence declared by the statement itself (Stage C C2).
 * `periodStart`/`periodEnd` come only from explicit "Beginning/Ending balance
 * as of" labels (see `findStatementPeriod`); balances are the amounts on those
 * rows; `declaredTotals` mirrors `findStatementTotals` ({credits, debits}).
 * An all-null draft declares nothing and is never persisted — absent headers
 * mean unknown interval coverage, never inferred from transaction dates.
 */
export interface StatementHeaderDraft {
  periodStart: string | null
  periodEnd: string | null
  declaredOpeningBalance: number | null
  declaredClosingBalance: number | null
  declaredTotals: { credits: number; debits: number } | null
  /** true when the draft carries any declared value. */
  hasDeclaredValues: boolean
}

export interface ProcessResult {
  rows: NormalizedRow[]
  errors: string[]
  skippedCount: number
  totalParsed: number
  reconciliation?: Reconciliation
  statementHeader: StatementHeaderDraft
  /** Present only when capture was requested (see `processCSV`). */
  extraction?: CsvExtraction
  profileHeaders?: string[]
}

export type { CsvExtraction } from './source-statements/extraction'

/** Cap on per-row error messages returned to the client (an overflow note is appended). */
const MAX_ERRORS = 20

/** Build the statement-header draft from a CSV preamble (never from rows). */
function headerDraftFromPreamble(preamble: string[][]): StatementHeaderDraft {
  const period = findStatementPeriod(preamble)
  const totals = findStatementTotals(preamble)
  const declaredTotals = totals.credits != null || totals.debits != null
    ? { credits: totals.credits ?? 0, debits: totals.debits ?? 0 }
    : null
  const draft: StatementHeaderDraft = {
    periodStart: period.periodStart ?? null,
    periodEnd: period.periodEnd ?? null,
    declaredOpeningBalance: period.openingBalance ?? null,
    declaredClosingBalance: period.closingBalance ?? null,
    declaredTotals,
    hasDeclaredValues: false,
  }
  draft.hasDeclaredValues =
    draft.periodStart != null || draft.declaredTotals != null || draft.declaredOpeningBalance != null
  return draft
}

/**
 * Per-row date parse.
 *
 *  - Explicit known format: strict — the row must match it.
 *  - Auto mode (no explicit format): the detected/detectable structured formats
 *    only. Never the native Date parser — V8 scrapes month-name substrings out
 *    of prose ("junk-0" → Jun 2000, "Row 0" → Jan 2000) and would silently
 *    invent dates. With a detected format, the structured fallback still
 *    rescues a stray row in another known format (e.g. one ISO datetime among
 *    DD.MM.YYYY rows); without one, the row fails loudly for the user to review.
 *  - Legacy unrecognised format id (e.g. an old profile's 'MM/dd/yyyy'): full
 *    leniency, including the native Date parser, as before.
 */
type DateParseVia = 'format' | 'structured' | 'native'

function parseRowDateDetailed(
  rawDate: string,
  format: string | null,
  autoMode: boolean,
): { date: Date | null; via: DateParseVia | null } {
  if (format) {
    const date = parseDateWithFormat(rawDate, format)
    if (date) return { date, via: 'format' }
  }
  if (autoMode) {
    const date = parseDateStructured(rawDate)
    return date ? { date, via: 'structured' } : { date: null, via: null }
  }
  if (!format || !isKnownDateFormat(format)) {
    // Legacy leniency (see parseRowDate): structured formats first, then
    // the native parser. Reported distinctly because a native-Date rescue
    // can invent dates from prose and is never evidence-grade.
    const structured = parseDateStructured(rawDate)
    if (structured) return { date: structured, via: 'structured' }
    const date = parseDateFallback(rawDate)
    return date ? { date, via: 'native' } : { date: null, via: null }
  }
  return { date: null, via: null } // explicit known format: strict
}

function parseRowDate(rawDate: string, format: string | null, autoMode: boolean): Date | null {
  return parseRowDateDetailed(rawDate, format, autoMode).date
}

/**
 * Parse a bank CSV with a column mapping.
 *
 * `capture` (Increment 2 F2) additionally returns `extraction` evidence
 * metadata (see `CsvExtraction` in source-statements/extraction.ts). It
 * never changes rows, skipped counts or reconciliation — with
 * capture off (the default) the result is exactly as before.
 */
export function processCSV(
  csvText: string,
  mapping: CsvMapping,
  accountId: string,
  capture = false
): ProcessResult {
  const structure = analyzeCsv(csvText)
  const availableColumns = structure.headers
  const profileHeaders = capture ? profileColumnNames(availableColumns) : undefined
  const structureErrors = capture && structure.tokenizerErrors.length
    ? ['Some CSV records may have merged. Check the quotation marks in the file.'] : []
  const makeExtraction = (verified: boolean, unreadable: number, ords: number[], fmt: string): CsvExtraction => {
    const { ambiguous, ...declared } = extractDeclaredFacts(structure.preamble, structure.headers, structure.rows, amountColumns)
    return {
      inputCount: structure.rows.length,
      unreadableCount: unreadable,
      extractionVerified: verified && !ambiguous,
      ordinals: ords,
      ...declared,
      delimiter: structure.delimiter,
      dateFormat: fmt,
      headerIndex: structure.headerIndex,
    }
  }

  // Validate that mapped columns actually exist in the CSV
  // Duplicate header names resolve to the first occurrence.
  const colIndex = (name: string | undefined) => (name ? availableColumns.indexOf(name) : -1)
  const split = isSplitMapping(mapping)
  const dateIdx = colIndex(mapping.dateCol)
  const amountIdx = split ? -1 : colIndex(mapping.amountCol)
  const debitIdx = split ? colIndex(mapping.debitCol) : -1
  const creditIdx = split ? colIndex(mapping.creditCol) : -1
  const amountColumns = (split ? [debitIdx, creditIdx] : [amountIdx]).filter(i => i >= 0)
  const descIdx = colIndex(mapping.descCol)
  const notesIdx = mapping.notesCol ? colIndex(mapping.notesCol) : -1

  const missingCols: string[] = []
  if (dateIdx === -1) missingCols.push(mapping.dateCol || '(date)')
  if (split) {
    if (debitIdx === -1) missingCols.push(mapping.debitCol || '(money out)')
    if (creditIdx === -1) missingCols.push(mapping.creditCol || '(money in)')
  } else if (amountIdx === -1) {
    missingCols.push(mapping.amountCol || '(amount)')
  }
  if (descIdx === -1) missingCols.push(mapping.descCol || '(description)')
  if (missingCols.length > 0) {
    return {
      rows: [],
      errors: [...structureErrors, `Column(s) not found in CSV: ${missingCols.map((c) => `"${c}"`).join(', ')}. Available columns: ${availableColumns.join(', ')}`],
      skippedCount: structure.rows.length,
      totalParsed: structure.rows.length,
      statementHeader: headerDraftFromPreamble(structure.preamble),
      // No mapped columns in this grid: nothing can be accounted for.
      ...(capture ? { profileHeaders, extraction: makeExtraction(false, structure.rows.length, [], mapping.dateFormat ?? '') } : {}),
    }
  }

  const headerCount = availableColumns.length
  const autoMode = !mapping.dateFormat
  const detection = autoMode ? detectDateFormat(structure.rows.map((r) => r[dateIdx] ?? '')) : null
  const dateFormat = mapping.dateFormat || detection?.format || null

  // Evidence flags (capture only; never affect parsing). A plain unreadable
  // row is NOT a failure here — it is counted exactly, and downstream
  // completeness refuses a pass for it.
  const mappedIndices = [dateIdx, descIdx, ...amountColumns]
  let evidenceOk =
    structure.rows.length > 0 &&
    new Set(mappedIndices).size === mappedIndices.length &&
    structure.tokenizerErrors.length === 0 &&
    !structure.headerAmbiguous &&
    structure.headerIndex < MAX_HEADER_SCAN &&
    !(autoMode && detection?.ambiguous) &&
    !(autoMode && !dateFormat)
  if (capture) {
    // A headerless transaction whose memo contains header vocabulary can
    // otherwise win the header scan and silently disappear from the count.
    if (!structure.headerless && availableColumns.some(h => parseDateStructured(h)) &&
        availableColumns.some(h => parseAmount(h, false) !== null)) evidenceOk = false
    // A best-effort detection may hide a tie between regional formats.
    // Re-evaluate the winning format on its own samples, without outliers.
    if (detection && detection.matchedRatio < 1 && dateFormat) {
      const primary = structure.rows.map(r => r[dateIdx]).filter(raw => parseDateWithFormat(raw, dateFormat))
      if (detectDateFormat(primary).ambiguous) evidenceOk = false
    }
    const seen = new Set<string>()
    const emptyIdx: number[] = []
    availableColumns.forEach((h, i) => {
      if (!h) emptyIdx.push(i)
      else if (seen.has(h)) evidenceOk = false
      else seen.add(h)
    })
    if (emptyIdx.length > 0 && structure.rows.some((r) => emptyIdx.some((idx) => r[idx]?.trim()))) evidenceOk = false
  }
  const ordinals: number[] = []

  const repairCtx: RepairContext = {
    headerCount,
    dateIdx,
    amountIdx: split ? debitIdx : amountIdx,
    ...(split ? { creditIdx } : {}),
    descIdx,
    notesIdx: notesIdx >= 0 ? notesIdx : undefined,
    delimiter: structure.delimiter,
    isDate: (v) => parseRowDate(v, dateFormat, autoMode) !== null,
  }

  const rows: NormalizedRow[] = []
  const allErrors: string[] = []
  let skippedCount = 0
  const totalParsed = structure.rows.length

  /** Validate one field array and build the normalized row, or return an error message. */
  const tryRow = (
    fields: string[],
    rowNum: number
  ): { ok: true; row: NormalizedRow; dateVia: DateParseVia; rawDate: string } | { ok: false; error: string } => {
    const rawDate = fields[dateIdx]
    const rawAmount = fields[amountIdx]
    const description = fields[descIdx]?.trim() ?? ''

    if (!rawDate?.trim()) {
      return { ok: false, error: `Row ${rowNum}: date column "${mapping.dateCol}" is empty` }
    }
    if (!split && !rawAmount?.trim()) {
      return { ok: false, error: `Row ${rowNum}: amount column "${mapping.amountCol}" is empty` }
    }

    const { date, via: dateVia } = parseRowDateDetailed(rawDate, dateFormat, autoMode)
    if (!date || !dateVia) {
      return {
        ok: false,
        error: mapping.dateFormat
          ? `Row ${rowNum}: "${rawDate}" doesn't match format ${mapping.dateFormat} — is the date column correct?`
          : `Row ${rowNum}: "${rawDate}" is not a recognisable date — is the date column correct?`,
      }
    }

    let amount: number
    if (split) {
      const result = resolveSplitAmount(fields[debitIdx], fields[creditIdx])
      if (!result.ok) {
        const debitName = mapping.debitCol!
        const creditName = mapping.creditCol!
        const error = result.reason === 'empty'
          ? `Row ${rowNum}: both "${debitName}" and "${creditName}" are empty`
          : result.reason === 'both'
            ? `Row ${rowNum}: both "${debitName}" (${result.debit}) and "${creditName}" (${result.credit}) have values — expected only one`
            : `Row ${rowNum}: "${result.raw}" in "${result.side === 'debit' ? debitName : creditName}" is not a valid number — is the column correct?`
        return { ok: false, error }
      }
      amount = result.amount
    } else {
      const parsedAmount = parseAmount(rawAmount, mapping.amountSign === 'inverted')
      if (parsedAmount === null) {
        return { ok: false, error: `Row ${rowNum}: "${rawAmount}" is not a valid number — is the amount column correct?` }
      }
      amount = parsedAmount
    }

    const rawData: Record<string, string> = {}
    availableColumns.forEach((h, i) => {
      if (h && !(h in rawData)) rawData[h] = fields[i] ?? ''
    })

    return {
      ok: true,
      dateVia,
      rawDate,
      row: {
        date,
        amount,
        description,
        notes: notesIdx >= 0 ? fields[notesIdx]?.trim() || undefined : undefined,
        rawData,
        duplicateHash: buildDuplicateHash({ accountId, date, amount, description }),
        occurrence: 0,
      },
    }
  }

  // Genuine repeats (two identical fares on one day) must not collapse into one
  // transaction. The base hash (occurrence 0) is the grouping key.
  const occurrenceCounts = new Map<string, number>()

  for (let i = 0; i < structure.rows.length; i++) {
    const fields = structure.rows[i]
    const rowNum = (structure.headerIndex >= 0 ? structure.headerIndex + 2 : 1) + i // approximate 1-based position in parsed grid; blank lines are skipped

    // A short row may be a trimmed export or a shifted amount. Legacy
    // parsing still pads it, but neither case proves exact alignment.
    if (capture && fields.length !== headerCount) evidenceOk = false

    // Pad short rows (exporter omitted trailing empty columns)
    const padded = fields.length < headerCount
      ? [...fields, ...Array(headerCount - fields.length).fill('')]
      : fields

    let result = tryRow(padded, rowNum)
    let wasRepaired = false
    if (!result.ok) {
      // The row may be structurally shifted (unquoted delimiter in a memo,
      // split thousands separator…). Repair only when unambiguous.
      const splitAmount = split ? resolveSplitAmount(fields[debitIdx], fields[creditIdx]) : null
      const hasTwoSplitAmounts = splitAmount !== null && !splitAmount.ok && splitAmount.reason === 'both'
      const repairIsUnsafe = split && (fields.length <= headerCount || hasTwoSplitAmounts)
      const repaired = repairIsUnsafe ? null : repairRow(fields, repairCtx)
      if (repaired) {
        wasRepaired = true
        result = tryRow(repaired, rowNum)
      }
    }

    if (result.ok) {
      if (capture) ordinals.push(i)
      // Repaired rows are reconstructions, not the record as written.
      if (wasRepaired || result.dateVia === 'native') evidenceOk = false
      if (capture && result.dateVia === 'structured' && !isDateValueUnambiguous(result.rawDate)) evidenceOk = false
      if (capture && amountHasUnsupportedPrecision(result.row.amount)) evidenceOk = false
      if (capture) {
        for (const index of amountColumns) {
          if (fields[index]?.trim() && !hasClearAmountFormat(fields[index])) evidenceOk = false
        }
        if (split && (parseAmount(fields[creditIdx], false) ?? 0) < 0) evidenceOk = false
      }
      const baseHash = result.row.duplicateHash
      const occurrence = occurrenceCounts.get(baseHash) ?? 0
      occurrenceCounts.set(baseHash, occurrence + 1)
      if (occurrence > 0) {
        result.row.occurrence = occurrence
        result.row.duplicateHash = buildDuplicateHash({
          accountId,
          date: result.row.date,
          amount: result.row.amount,
          description: result.row.description,
          occurrence,
        })
      }
      rows.push(result.row)
    }
    else {
      skippedCount++
      allErrors.push(result.error)
    }
  }

  // Surface all failures up to a cap, with an explicit overflow note
  const errors = allErrors.slice(0, MAX_ERRORS)
  if (allErrors.length > MAX_ERRORS) {
    errors.push(`…and ${allErrors.length - MAX_ERRORS} more row(s) failed to parse.`)
  }

  // If we skipped everything or nearly everything, add a summary hint
  if (skippedCount > 0 && skippedCount === totalParsed && allErrors.length > 0) {
    errors.unshift(`All ${totalParsed} rows failed to parse. Check that your column selections match the CSV.`)
  } else if (skippedCount > totalParsed * 0.5 && allErrors.length > 0) {
    errors.unshift(`${skippedCount} of ${totalParsed} rows were skipped due to parse errors.`)
  }

  // Cross-check against the statement's own declared totals when present
  let reconciliation: Reconciliation | undefined
  const totals = findStatementTotals(structure.preamble)
  if (totals.credits != null || totals.debits != null) {
    const sign = !split && mapping.amountSign === 'inverted' ? -1 : 1
    const actualCredits = rows.reduce((s, r) => (r.amount * sign > 0 ? s + r.amount * sign : s), 0)
    const actualDebits = rows.reduce((s, r) => (r.amount * sign < 0 ? s + r.amount * sign : s), 0)
    const creditsMatch =
      totals.credits == null ? null : Math.abs(Math.abs(actualCredits) - Math.abs(totals.credits)) < 0.01
    const debitsMatch =
      totals.debits == null ? null : Math.abs(Math.abs(actualDebits) - Math.abs(totals.debits)) < 0.01
    reconciliation = {
      expectedCredits: totals.credits ?? null,
      expectedDebits: totals.debits ?? null,
      actualCredits: Math.round(actualCredits * 100) / 100,
      actualDebits: Math.round(actualDebits * 100) / 100,
      creditsMatch,
      debitsMatch,
      matched: (creditsMatch ?? true) && (debitsMatch ?? true),
    }
  }

  return {
    rows, errors: [...structureErrors, ...errors], skippedCount, totalParsed,
    ...(reconciliation ? { reconciliation } : {}),
    statementHeader: headerDraftFromPreamble(structure.preamble),
    ...(capture ? { profileHeaders, extraction: makeExtraction(evidenceOk, skippedCount, ordinals, dateFormat ?? '') } : {}),
  }
}
