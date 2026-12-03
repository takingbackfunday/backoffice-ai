/**
 * Classification (SDD §3). Every in-scope row (or split portion of one) lands
 * in exactly one bucket; the first matching precedence rule wins:
 *
 *   1. Active tax-close allocation (rent income / expense / refundable deposit).
 *   2. `MovementMatch` leg (TRANSFER → TRANSFER, CARD_SETTLEMENT → CARD_PAYMENT).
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
  StatementBucketId,
  STATEMENT_BUCKETS,
  StatementRole,
  StatementRowInput,
  StatementWarningCode,
  sumCents,
} from './types'

export type ClassifyWarning = {
  code: StatementWarningCode
  transactionId: string
  subjectKey: string
  amountCents: Cents | null
  message: string
}

export type ClassifyInput = {
  rows: StatementRowInput[]
  allocationsByTransactionId?: ReadonlyMap<string, AllocationPortionInput[]>
  movementMatchesByTransactionId?: ReadonlyMap<string, 'TRANSFER' | 'CARD_SETTLEMENT'>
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

const DEFAULT_CAPITAL_THRESHOLD_CENTS = 250_000 // $2,500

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

/** True when the category/group name reads as repairs or maintenance. */
function looksLikeRepair(name: string | null | undefined): boolean {
  return Boolean(name && /repair|maintenance/i.test(name))
}

/** True when the category/group name reads as a rent line. */
function looksLikeRent(name: string | null | undefined): boolean {
  return Boolean(name && /rent/i.test(name))
}

export function classifyRows(input: ClassifyInput): ClassifyResult {
  const personal = new Set(input.personalWorkspaceIds ?? [])
  const allocations = input.allocationsByTransactionId ?? new Map<string, AllocationPortionInput[]>()
  const movements = input.movementMatchesByTransactionId ?? new Map<string, 'TRANSFER' | 'CARD_SETTLEMENT'>()
  const threshold = input.capitalThresholdCents ?? DEFAULT_CAPITAL_THRESHOLD_CENTS
  const lines: ClassifiedLine[] = []
  const warnings: ClassifyWarning[] = []
  let grossActivityCents = 0

  const warn = (warning: ClassifyWarning, line: ClassifiedLine) => {
    warnings.push(warning)
    if (!line.warnings.includes(warning.code)) line.warnings.push(warning.code)
  }

  /** Rules 2–6 for one amount. */
  const classifyAmount = (
    row: StatementRowInput,
    amountCents: Cents,
    line: ClassifiedLine,
    movementKind: 'TRANSFER' | 'CARD_SETTLEMENT' | undefined,
  ): LineClassification => {
    const role = row.category?.statementRole ?? null
    const plTyped = row.category?.groupTaxType === 'income' || row.category?.groupTaxType === 'expense'

    // Rule 2 — movement match.
    if (movementKind) {
      if (plTyped) {
        warn({
          code: 'MATCHED_MOVEMENT_ON_PL',
          transactionId: row.transactionId,
          subjectKey: row.transactionId,
          amountCents,
          message: 'A matched transfer or card payment has a P&L-typed category; confirm the movement is not income or an expense.',
        }, line)
      }
      return { bucket: movementKind === 'TRANSFER' ? 'TRANSFER' : 'CARD_PAYMENT', rule: 2, groupId: null, groupName: null, categoryId: null, categoryName: null }
    }

    // Rule 3 — personal project rows are owner equity, never P&L.
    if (row.workspaceId !== null && personal.has(row.workspaceId) && role !== 'TRANSFER' && role !== 'CARD_PAYMENT') {
      if (plTyped) {
        warn({
          code: 'PERSONAL_PROJECT_PL',
          transactionId: row.transactionId,
          subjectKey: row.transactionId,
          amountCents,
          message: 'P&L-typed activity is booked on a personal project; it is treated as owner equity, not revenue or expense.',
        }, line)
      }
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
    const portions = allocations.get(row.transactionId)
    const movementKind = movements.get(row.transactionId)

    if (portions && portions.length > 0) {
      let allocatedCents = 0
      for (const portion of portions) {
        if (!Number.isSafeInteger(portion.amountCents)) {
          throw new Error(`allocation portion for ${row.transactionId} is not integer cents`)
        }
        if (portion.amountCents === 0) continue
        allocatedCents += portion.amountCents
        const line = baseLine(row, portion.amountCents)
        if (portion.treatment === 'rent_income') {
          lines.push({ ...line, bucket: 'REVENUE', rule: 1, ...pnlGroupFor(row, 'REVENUE') })
        } else if (portion.treatment === 'expense') {
          lines.push({ ...line, bucket: 'EXPENSE', rule: 1, ...pnlGroupFor(row, 'EXPENSE') })
        } else if (portion.treatment === 'refundable_deposit') {
          lines.push({ ...line, bucket: portion.amountCents >= 0 ? 'DEPOSIT_HELD' : 'DEPOSIT_RETURNED', rule: 1 })
        } else {
          // excluded / unresolved fall through to rule 2 for their amount
          lines.push({ ...line, ...classifyAmount(row, portion.amountCents, line, movementKind) })
        }
      }
      const residualCents = row.amountCents - allocatedCents
      if (residualCents !== 0) {
        const line = baseLine(row, residualCents)
        lines.push({ ...line, ...classifyAmount(row, residualCents, line, movementKind) })
      }
    } else {
      const line = baseLine(row, row.amountCents)
      lines.push({ ...line, ...classifyAmount(row, row.amountCents, line, movementKind) })
    }
  }

  // Cross-line warnings that depend on the classified bucket and the description.
  const rowById = new Map(input.rows.map(row => [row.transactionId, row]))
  for (const line of lines) {
    const row = rowById.get(line.transactionId)
    if (!row || line.amountCents === 0) continue
    if (line.bucket === 'REVENUE' && /\binterest\b/i.test(row.description) && (looksLikeRent(line.categoryName) || looksLikeRent(line.groupName))) {
      warn({
        code: 'INTEREST_AS_RENT',
        transactionId: row.transactionId,
        subjectKey: row.transactionId,
        amountCents: line.amountCents,
        message: 'An income row that looks like interest is booked in a rent category; confirm the category.',
      }, line)
    }
    if (line.bucket === 'EXPENSE' && Math.abs(line.amountCents) >= threshold && (looksLikeRepair(line.categoryName) || looksLikeRepair(line.groupName))) {
      warn({
        code: 'CAPITAL_CANDIDATE',
        transactionId: row.transactionId,
        subjectKey: row.transactionId,
        amountCents: line.amountCents,
        message: `A repair or maintenance row of ${(Math.abs(line.amountCents) / 100).toFixed(2)} may be a capital improvement; the owner decides.`,
      }, line)
    }
  }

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
