/**
 * Classification (SDD §3). Every in-scope row (or split portion of one) lands
 * in exactly one bucket; the first matching precedence rule wins:
 *
 *   1. Active tax-close allocation (rent income / expense / refundable deposit).
 *   2. `MovementMatch` leg (TRANSFER → TRANSFER, CARD_SETTLEMENT → CARD_PAYMENT)
 *      for the signed `matchedCents` portion only; any remainder of the row is
 *      an UNCLASSIFIED `PARTIAL_MOVEMENT_REMAINDER`, never folded into the
 *      movement bucket. An allocation whose fallthrough portions cannot cover
 *      `matchedCents` fails closed as one UNCLASSIFIED row
 *      (`CONFLICTING_MOVEMENT_ALLOCATION`).
 *   3. Personal project → owner equity (draw / contribution).
 *   4. `Category.statementRole`.
 *   5. Category group `taxType`.
 *   6. Uncategorized or legacy label → UNCLASSIFIED.
 *
 * Excluded or unresolved allocation portions fall through to rule 2 for their
 * amount. The bucket totals sum to the gross signed activity of the scope to
 * the cent (the disjoint-bridge invariant, same rule as `tax-close/bridge.ts`).
 *
 * Pure, integer cents, no I/O.
 */

import {
  AllocationPortionInput,
  Cents,
  ClassifiedLine,
  MovementMatchInput,
  StatementBucketId,
  STATEMENT_BUCKETS,
  StatementRole,
  StatementRowInput,
  StatementWarningCode,
  sumCents,
} from './types'
import { statementWarningRules } from '@/lib/tax-warnings/registry'
import { applyExpenseLineEvidence } from './evidence'

export type ClassifyWarning = {
  code: StatementWarningCode
  transactionId: string
  subjectKey: string
  amountCents: Cents | null
  message: string
}

export type ClassifyInput = {
  rows: StatementRowInput[]
  /** Rule 1 portions keyed by `lineId` (`transactionId` or `${transactionId}:${splitId}`). */
  allocationsByLineId?: ReadonlyMap<string, AllocationPortionInput[]>
  /** Rule 2 signed movement legs keyed by `lineId`. */
  movementMatchesByLineId?: ReadonlyMap<string, MovementMatchInput>
  personalWorkspaceIds?: string[]
  /** Repairs/maintenance at or above this amount are flagged, never reclassified. */
  capitalThresholdCents?: number
}

export type ClassifyResult = {
  lines: ClassifiedLine[]
  bucketTotals: Record<StatementBucketId, Cents>
  grossActivityCents: Cents
  ties: boolean
  violations: string[]
  warnings: ClassifyWarning[]
}

export const ROLE_TO_BUCKET: Record<StatementRole, StatementBucketId> = {
  TRANSFER: 'TRANSFER',
  CARD_PAYMENT: 'CARD_PAYMENT',
  OWNER_DRAW: 'OWNER_DRAW',
  OWNER_CONTRIBUTION: 'OWNER_CONTRIBUTION',
  LOAN_PROCEEDS: 'LOAN_PROCEEDS',
  LOAN_PRINCIPAL: 'LOAN_PRINCIPAL',
  DEPOSIT_HELD: 'DEPOSIT_HELD',
  DEPOSIT_RETURNED: 'DEPOSIT_RETURNED',
  CAPITAL_PURCHASE: 'CAPITAL_PURCHASE',
  // R2 single-source wiring: proceeds are their own bucket; the fixed-assets
  // attribution term folds them back in beside CAPITAL_PURCHASE. Stored
  // snapshots render from their stored bucketTotals keys, so legacy payloads
  // stay byte-identical.
  ASSET_SALE_PROCEEDS: 'ASSET_SALE_PROCEEDS',
  // R3: escrow contributions (outflows negative) and refunds (inflows
  // positive) on the ESCROW-role category; the 8th attribution bucket in
  // balance-sheet.ts reconciles them against the reserve entries.
  ESCROW: 'ESCROW',
}

export const RENTAL_INCOME_GROUP = { id: '__rental_income', name: 'Rental income' } as const
export const OTHER_EXPENSES_GROUP = { id: '__other_expenses', name: 'Other expenses' } as const

export function emptyBucketTotals(): Record<StatementBucketId, Cents> {
  return Object.fromEntries(STATEMENT_BUCKETS.map(bucket => [bucket, 0])) as Record<StatementBucketId, Cents>
}

export function summarizeBuckets(lines: ClassifiedLine[]): Record<StatementBucketId, Cents> {
  const totals = emptyBucketTotals()
  for (const line of lines) totals[line.bucket] += line.amountCents
  return totals
}

type LineCore = Pick<
  ClassifiedLine,
  'bucket' | 'rule' | 'groupId' | 'groupName' | 'categoryId' | 'categoryName' | 'unclassifiedReason' | 'warnings'
>
type LineClassification = Omit<LineCore, 'warnings'>

function baseLine(row: StatementRowInput, amountCents: Cents): ClassifiedLine {
  return {
    transactionId: row.transactionId,
    splitId: row.splitId ?? null,
    accountId: row.accountId,
    workspaceId: row.workspaceId,
    date: row.date,
    amountCents,
    bucket: 'UNCLASSIFIED',
    rule: 6,
    groupId: null, groupName: null, categoryId: null, categoryName: null,
    warnings: [],
  }
}

export function classifyRows(input: ClassifyInput): ClassifyResult {
  const personal = new Set(input.personalWorkspaceIds ?? [])
  const allocations = input.allocationsByLineId ?? new Map<string, AllocationPortionInput[]>()
  const movements = input.movementMatchesByLineId ?? new Map<string, MovementMatchInput>()
  const lineKey = (row: StatementRowInput) => row.lineId ?? row.transactionId
  const lines: ClassifiedLine[] = []
  const warnings: ClassifyWarning[] = []
  let grossActivityCents = 0

  const warn = (warning: ClassifyWarning, line: ClassifiedLine) => {
    warnings.push(warning)
    if (!line.warnings.includes(warning.code)) line.warnings.push(warning.code)
  }
  function evaluate(row: StatementRowInput, line: ClassifiedLine, signals: Parameters<typeof statementWarningRules>[0]) {
    for (const warning of statementWarningRules(signals, input.capitalThresholdCents)) {
      warn({ ...warning, transactionId: row.transactionId, subjectKey: row.transactionId, amountCents: signals.amountCents }, line)
    }
  }

  /** Rule 2 portion: only the cents a validated movement match covers. */
  const emitMatchedPortion = (row: StatementRowInput, amountCents: Cents, match: MovementMatchInput) => {
    const line = baseLine(row, amountCents)
    const plTyped = row.category?.groupTaxType === 'income' || row.category?.groupTaxType === 'expense'
    evaluate(row, line, { amountCents, description: row.description, categoryName: null, groupName: null, plTyped, matchedMovement: true })
    lines.push({
      ...line,
      bucket: match.kind === 'TRANSFER' ? 'TRANSFER' : 'CARD_PAYMENT',
      rule: 2, groupId: null, groupName: null, categoryId: null, categoryName: null,
    })
  }

  /** The uncovered remainder of a matched leg: visible, never movement-bucketed. */
  const emitPartialRemainder = (row: StatementRowInput, amountCents: Cents) => {
    if (amountCents === 0) return
    const line = baseLine(row, amountCents)
    const classified: ClassifiedLine = {
      ...line, bucket: 'UNCLASSIFIED', rule: 2, groupId: null, groupName: null,
      categoryId: null, categoryName: null, unclassifiedReason: 'UNCLASSIFIED',
    }
    lines.push(classified)
    warn({
      code: 'PARTIAL_MOVEMENT_REMAINDER',
      transactionId: row.transactionId,
      subjectKey: lineKey(row),
      amountCents,
      message: 'Only part of this entry is covered by a matched transfer or card payment; the remainder is unclassified until separately supported.',
    }, classified)
  }

  /** Allocated row whose fallthrough cannot cover the matched cents: fail closed. */
  const emitConflictingRow = (row: StatementRowInput) => {
    const line = baseLine(row, row.amountCents)
    const classified: ClassifiedLine = {
      ...line, bucket: 'UNCLASSIFIED', rule: 2, groupId: null, groupName: null,
      categoryId: null, categoryName: null, unclassifiedReason: 'UNCLASSIFIED',
    }
    lines.push(classified)
    warn({
      code: 'CONFLICTING_MOVEMENT_ALLOCATION',
      transactionId: row.transactionId,
      subjectKey: lineKey(row),
      amountCents: row.amountCents,
      message: 'This allocation conflicts with the matched movement amount, so the whole entry is unclassified until the allocation or match is corrected.',
    }, classified)
  }

  /** Rules 3–6 for one amount (rule 2 portions are emitted by the helpers above). */
  const classifyAmount = (
    row: StatementRowInput,
    amountCents: Cents,
    line: ClassifiedLine,
  ): LineClassification => {
    const role = row.category?.statementRole ?? null
    const plTyped = row.category?.groupTaxType === 'income' || row.category?.groupTaxType === 'expense'

    // Rule 3 — personal project rows are owner equity, never P&L.
    if (row.workspaceId !== null && personal.has(row.workspaceId) && role !== 'TRANSFER' && role !== 'CARD_PAYMENT') {
      evaluate(row, line, { amountCents, description: row.description, categoryName: null, groupName: null, plTyped, personalProject: true })
      return {
        bucket: amountCents >= 0 ? 'OWNER_CONTRIBUTION' : 'OWNER_DRAW',
        rule: 3,
        groupId: null, groupName: null,
        categoryId: row.category?.id ?? null, categoryName: row.category?.name ?? null,
      }
    }

    // Rule 4 — explicit statement role.
    if (role) {
      return {
        bucket: ROLE_TO_BUCKET[role],
        rule: 4,
        groupId: null, groupName: null,
        categoryId: row.category?.id ?? null, categoryName: row.category?.name ?? null,
      }
    }

    // Rule 5 — category group tax type.
    if (row.category && row.category.groupTaxType === 'income') {
      return {
        bucket: 'REVENUE', rule: 5,
        groupId: row.category.groupId, groupName: row.category.groupName,
        categoryId: row.category.id, categoryName: row.category.name,
      }
    }
    if (row.category && row.category.groupTaxType === 'expense') {
      return {
        bucket: 'EXPENSE', rule: 5,
        groupId: row.category.groupId, groupName: row.category.groupName,
        categoryId: row.category.id, categoryName: row.category.name,
      }
    }

    // Rule 5/6 — nothing P&L-shaped.
    return {
      bucket: 'UNCLASSIFIED',
      rule: row.category ? 5 : 6,
      groupId: null, groupName: null,
      categoryId: row.category?.id ?? null,
      categoryName: row.category?.name ?? row.legacyLabel,
      unclassifiedReason: row.category ? 'UNCLASSIFIED_ROLE' : 'UNCLASSIFIED',
    }
  }

  for (const row of input.rows) {
    if (!Number.isSafeInteger(row.amountCents)) throw new Error(`row ${row.transactionId} is not integer cents`)
    grossActivityCents += row.amountCents
    const portions = allocations.get(lineKey(row))
    const movement = movements.get(lineKey(row))

    if (portions && portions.length > 0) {
      const firstLineIndex = lines.length
      const assertPortion = (portion: AllocationPortionInput) => {
        if (!Number.isSafeInteger(portion.amountCents)) {
          throw new Error(`allocation portion for ${row.transactionId} is not integer cents`)
        }
      }
      const emitRule1Portion = (portion: AllocationPortionInput) => {
        const line = baseLine(row, portion.amountCents)
        if (portion.treatment === 'rent_income') {
          lines.push({ ...line, bucket: 'REVENUE', rule: 1, ...pnlGroupFor(row, 'REVENUE') })
        } else if (portion.treatment === 'expense') {
          lines.push({ ...line, bucket: 'EXPENSE', rule: 1, ...pnlGroupFor(row, 'EXPENSE') })
        } else if (portion.treatment === 'refundable_deposit') {
          lines.push({ ...line, bucket: portion.amountCents >= 0 ? 'DEPOSIT_HELD' : 'DEPOSIT_RETURNED', rule: 1 })
        } else {
          return false
        }
        return true
      }
      if (movement) {
        // Portion-level matched budget (parity with tax-close/report.ts):
        // rule-1 portions classify normally, but the excluded/unresolved
        // fallthrough (plus the row residual) must cover the matched cents.
        // When it cannot, rule 1 would claim cents the movement already
        // claimed — fail closed with the whole row UNCLASSIFIED.
        let allocatedCents = 0
        const fallthroughAmounts: Cents[] = []
        for (const portion of portions) {
          assertPortion(portion)
          allocatedCents += portion.amountCents
          if (portion.amountCents !== 0 && (portion.treatment === 'excluded' || portion.treatment === 'unresolved')) {
            fallthroughAmounts.push(portion.amountCents)
          }
        }
        const residualCents = row.amountCents - allocatedCents
        if (residualCents !== 0) fallthroughAmounts.push(residualCents)
        const matchedSign = Math.sign(movement.matchedCents)
        const matchedAbs = Math.abs(movement.matchedCents)
        const sameSignCover = fallthroughAmounts
          .filter(amount => Math.sign(amount) === matchedSign)
          .reduce((total, amount) => total + Math.abs(amount), 0)
        if (sameSignCover < matchedAbs) {
          emitConflictingRow(row)
        } else {
          let remainingMatchedAbs = matchedAbs
          const emitFallthrough = (amountCents: Cents) => {
            if (amountCents === 0) return
            // Opposite-sign cents can never be part of the matched movement.
            if (Math.sign(amountCents) !== matchedSign) {
              emitPartialRemainder(row, amountCents)
              return
            }
            const takeAbs = Math.min(Math.abs(amountCents), remainingMatchedAbs)
            remainingMatchedAbs -= takeAbs
            const matchedPortion = Math.sign(amountCents) * takeAbs
            const leftoverCents = amountCents - matchedPortion
            if (matchedPortion !== 0) emitMatchedPortion(row, matchedPortion, movement)
            if (leftoverCents !== 0) emitPartialRemainder(row, leftoverCents)
          }
          for (const portion of portions) {
            assertPortion(portion)
            if (portion.amountCents === 0) continue
            if (!emitRule1Portion(portion)) emitFallthrough(portion.amountCents)
          }
          emitFallthrough(residualCents)
        }
      } else {
        let allocatedCents = 0
        for (const portion of portions) {
          assertPortion(portion)
          if (portion.amountCents === 0) continue
          allocatedCents += portion.amountCents
          if (!emitRule1Portion(portion)) {
            const line = baseLine(row, portion.amountCents)
            lines.push({ ...line, ...classifyAmount(row, portion.amountCents, line) })
          }
        }
        const residualCents = row.amountCents - allocatedCents
        if (residualCents !== 0) {
          const line = baseLine(row, residualCents)
          lines.push({ ...line, ...classifyAmount(row, residualCents, line) })
        }
      }
      // A legacy transaction-level allocation on a split row applies at
      // transaction level but warns (SDD §3.9).
      if (row.allocationIgnoresSplits && lines.length > firstLineIndex) {
        lines[firstLineIndex].warnings.push('ALLOCATION_IGNORES_SPLITS')
        warnings.push({
          code: 'ALLOCATION_IGNORES_SPLITS',
          transactionId: row.transactionId,
          subjectKey: lineKey(row),
          amountCents: null,
          message: 'This allocation was recorded at transaction level and ignores the row’s split lines; re-derive it from the splits.',
        })
      }
    } else if (movement) {
      // Unallocated matched leg: the covered cents are the movement bucket,
      // the signed remainder stays UNCLASSIFIED on its own line.
      if (movement.matchedCents !== 0) emitMatchedPortion(row, movement.matchedCents, movement)
      emitPartialRemainder(row, row.amountCents - movement.matchedCents)
    } else {
      const line = baseLine(row, row.amountCents)
      lines.push({ ...line, ...classifyAmount(row, row.amountCents, line) })
    }
  }

  // Cross-line warnings that depend on the classified bucket and the description.
  const rowByLineKey = new Map(input.rows.map(row => [`${row.transactionId}:${row.splitId ?? ''}`, row]))
  for (const line of lines) {
    const row = rowByLineKey.get(`${line.transactionId}:${line.splitId ?? ''}`)
    if (row) evaluate(row, line, { bucket: line.bucket, description: row.description, amountCents: line.amountCents,
      categoryName: line.categoryName, groupName: line.groupName })
  }

  // H1: optional forward-only evidence on EXPENSE lines (no-op without row.evidence).
  applyExpenseLineEvidence(lines, input.rows)

  const bucketTotals = summarizeBuckets(lines)
  const accountedNetCents = sumCents(STATEMENT_BUCKETS.map(bucket => bucketTotals[bucket]))
  const violations: string[] = []
  if (accountedNetCents !== grossActivityCents) {
    violations.push(`buckets do not tie to gross ledger (off by ${grossActivityCents - accountedNetCents} cents)`)
  }

  return {
    lines,
    bucketTotals,
    grossActivityCents,
    ties: violations.length === 0,
    violations,
    warnings: warnings.sort((a, b) =>
      a.code.localeCompare(b.code) || Math.abs(b.amountCents ?? 0) - Math.abs(a.amountCents ?? 0) || a.transactionId.localeCompare(b.transactionId)),
  }
}

/** Rule 1 grouping: the row's own P&L group when it matches, else the fallback. */
function pnlGroupFor(row: StatementRowInput, bucket: 'REVENUE' | 'EXPENSE'): Pick<LineCore, 'groupId' | 'groupName' | 'categoryId' | 'categoryName'> {
  const category = row.category
  const matches = bucket === 'REVENUE' ? category?.groupTaxType === 'income' : category?.groupTaxType === 'expense'
  if (matches && category) {
    return { groupId: category.groupId, groupName: category.groupName, categoryId: category.id, categoryName: category.name }
  }
  const fallback = bucket === 'REVENUE' ? RENTAL_INCOME_GROUP : OTHER_EXPENSES_GROUP
  return { groupId: fallback.id, groupName: fallback.name, categoryId: null, categoryName: null }
}
