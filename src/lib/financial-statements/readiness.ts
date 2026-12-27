/**
 * Readiness (SDD §7): live blockers, warnings, waivers and a prioritized
 * `nextActions` queue. Blockers gate issue; warnings never do. A waivable
 * blocker needs a signed explanation; a non-waivable one must be resolved.
 *
 * Pure, integer cents, no I/O.
 */

import {
  AccountInfo,
  AnchorConflict,
  BalanceAtResult,
  BalanceItemInput,
  BalanceSheet,
  Blocker,
  Cents,
  DebtInput,
  FixedAssetInput,
  NextAction,
  PropertyInput,
  Readiness,
  ReadinessStepState,
  ReadinessWarning,
  RollForwardCheck,
  StatementBlockerCode,
  STATEMENT_STEPS,
  StatementBucketId,
  StatementRowInput,
  StatementScope,
  StatementStep,
  StatementWarningCode,
  WaiverInput,
  sumCents,
} from './types'
import type { ClassifyWarning } from './classify'
import { daysBetween, monthKey, periodMonthEnd } from './balances'
import { latestItemValue, nearestDebtBalance } from './balance-sheet'
import type { CoverageGap } from './types'

const WARNING_STEP: Record<StatementWarningCode, StatementStep> = {
  STALE_AS_OF: 'scope',
  ANCHOR_FAR: 'books',
  MATCHED_MOVEMENT_ON_PL: 'classify',
  PERSONAL_PROJECT_PL: 'classify',
  INTEREST_AS_RENT: 'classify',
  CAPITAL_CANDIDATE: 'classify',
  ALLOCATION_IGNORES_SPLITS: 'classify',
  PARTIAL_MOVEMENT_REMAINDER: 'classify',
  CONFLICTING_MOVEMENT_ALLOCATION: 'classify',
  DEBT_BALANCE_FAR: 'assets_debts',
  PRINCIPAL_NOT_RECORDED: 'assets_debts',
  DEPOSIT_MISMATCH: 'assets_debts',
  ESCROW_NEGATIVE: 'assets_debts',
  ESCROW_ANCHOR_MISMATCH: 'assets_debts',
  OVERDRAFT: 'review',
}

/** Days within which the as-of date is considered current for a lender. */
export const STALE_DAYS = 90
/** SBA 7(a) allows up to 120 days before submission (SOP 50 10 8.1). */
export const STALE_DAYS_SBA = 120
const FAR_DAYS = 31
const MISSING_DAYS = 120

/**
 * R1 — coverage per account through the as-of date. An account is silent when
 * it never appears, when a month is empty although later months have rows, or
 * when its last row is more than 31 days before the as-of date. Each gap is
 * waivable only with an explicit zero-activity confirmation.
 */
export function coverageGaps(
  accounts: AccountInfo[],
  rows: StatementRowInput[],
  fiscalYear: number,
  asOfDate: string,
): CoverageGap[] {
  const gaps: CoverageGap[] = []
  const asOfMonth = monthKey(asOfDate)
  const months: string[] = []
  for (let year = fiscalYear; year <= Number(asOfDate.slice(0, 4)); year += 1) {
    for (let month = 1; month <= 12; month += 1) {
      const key = `${year}-${String(month).padStart(2, '0')}`
      if (key > asOfMonth) break
      if (key < `${fiscalYear}-01`) continue
      months.push(key)
    }
  }
  for (const account of accounts) {
    const accountRows = rows.filter(row => row.accountId === account.id)
    if (accountRows.length === 0) {
      gaps.push({
        accountId: account.id,
        subjectKey: account.id,
        month: null,
        kind: 'no_rows',
        message: `${account.name} has no ledger rows from ${fiscalYear}-01-01 to ${asOfDate}.`,
      })
      continue
    }
    const lastRow = accountRows.reduce((max, row) => (row.date > max ? row.date : max), accountRows[0].date)
    for (const month of months) {
      const end = periodMonthEnd(month)
      if (end >= asOfDate) continue
      const hasRows = accountRows.some(row => monthKey(row.date) === month)
      const hasLaterRows = accountRows.some(row => row.date > end)
      if (!hasRows && hasLaterRows) {
        gaps.push({
          accountId: account.id,
          subjectKey: `${account.id}:${month}`,
          month,
          kind: 'interior_month',
          message: `${account.name} has no rows in ${month} although later months do.`,
        })
      }
    }
    if (daysBetween(lastRow, asOfDate) > FAR_DAYS) {
      gaps.push({
        accountId: account.id,
        subjectKey: account.id,
        month: null,
        kind: 'silent_tail',
        message: `${account.name} has no rows after ${lastRow}, ${daysBetween(lastRow, asOfDate)} days before the as-of date.`,
      })
    }
  }
  return gaps
}

export type ReadinessInput = {
  scope: StatementScope
  today: string
  accounts: AccountInfo[]
  rows: StatementRowInput[]
  /** Balances at O and D per account, from `balanceAt`. */
  balances: { accountId: string; opening: BalanceAtResult; closing: BalanceAtResult }[]
  anchorConflicts: AnchorConflict[]
  rollForward: RollForwardCheck[]
  classifyWarnings: ClassifyWarning[]
  bucketTotals: Record<StatementBucketId, Cents>
  /**
   * Non-offsettable unclassified totals from the classified lines. Optional
   * for direct callers: when absent, derived from the signed bucket net (the
   * pre-partial-match behavior). Preview always passes line-derived values.
   */
  unclassified?: { count: number; absCents: Cents }
  /** Partial movement remainders among the unclassified lines; absent = derived from classifyWarnings. */
  partialMovementRemainders?: { count: number; absCents: Cents }
  /** Rows failed closed for a conflicting movement allocation; absent = derived from classifyWarnings. */
  conflictingMovementAllocations?: { count: number; absCents: Cents }
  balanceSheet: BalanceSheet
  debts: DebtInput[]
  balanceItems: BalanceItemInput[]
  /** Fixed-asset register rows (R2 single-source); absent = legacy items only. */
  fixedAssets?: FixedAssetInput[]
  properties: PropertyInput[]
  waivers: WaiverInput[]
}

function blocker(
  code: StatementBlockerCode,
  step: StatementStep,
  subjectKey: string,
  message: string,
  amountCents: Cents | null,
  waivable: boolean,
  lineCount?: number,
): Blocker {
  return { code, step, subjectKey, message, amountCents, waivable, ...(lineCount !== undefined ? { lineCount } : {}) }
}

export function buildReadiness(input: ReadinessInput): Readiness {
  const { scope, accounts, rows, debts, balanceItems, properties } = input
  const asOf = scope.asOfDate
  const opening = `${scope.fiscalYear - 1}-12-31`
  const blockers: Blocker[] = []
  const warnings: ReadinessWarning[] = []

  // ── Scope ────────────────────────────────────────────────────────────────
  if (!scope.entityName?.trim()) {
    blockers.push(blocker('SCOPE_INCOMPLETE', 'scope', 'entity', 'The entity name as it appears on the loan application is required.', null, false))
  }
  if (scope.accountIds.length === 0) {
    blockers.push(blocker('SCOPE_INCOMPLETE', 'scope', 'accounts', 'At least one in-scope account is required.', null, false))
  }
  if (!scope.asOfDate || !/^\d{4}-\d{2}-\d{2}$/.test(scope.asOfDate)) {
    blockers.push(blocker('SCOPE_INCOMPLETE', 'scope', 'as_of', 'A month-end as-of date is required.', null, false))
  } else if (periodMonthEnd(monthKey(asOf)) !== asOf || scope.fiscalYear !== Number(asOf.slice(0, 4))) {
    blockers.push(blocker('SCOPE_INCOMPLETE', 'scope', 'as_of', 'The as-of date must be a month-end inside the fiscal year.', null, false))
  }
  if (scope.basis.toUpperCase() !== 'CASH') {
    blockers.push(blocker('SCOPE_INCOMPLETE', 'scope', 'basis', 'Only the cash basis is supported in v1.', null, false))
  }
  if (!scope.currency || new Set(accounts.map(account => account.currency)).size > 1) {
    blockers.push(blocker('MULTI_CURRENCY', 'scope', 'currency', 'All in-scope accounts must share one currency.', null, false))
  }
  const ageDays = daysBetween(asOf, input.today)
  if (ageDays > STALE_DAYS) {
    warnings.push({
      code: 'STALE_AS_OF',
      step: 'scope',
      subjectKey: 'as_of',
      message: `The as-of date is ${ageDays} days old. Lenders typically want statements dated within ${STALE_DAYS} days; SBA 7(a) allows up to ${STALE_DAYS_SBA}.`,
      amountCents: null,
    })
  }

  // ── Books: coverage, anchors, roll-forward ───────────────────────────────
  for (const gap of coverageGaps(accounts, rows, scope.fiscalYear, asOf)) {
    blockers.push(blocker('COVERAGE_GAP', 'books', gap.subjectKey, gap.message, null, true))
  }
  for (const conflict of input.anchorConflicts) {
    blockers.push(blocker(
      'ANCHOR_CONFLICT', 'books', `${conflict.accountId}:${conflict.date}`,
      `Two anchors disagree on ${conflict.date} (${conflict.balancesCents.map(value => (value / 100).toFixed(2)).join(' vs ')}).`,
      null, false,
    ))
  }
  const accountName = new Map(accounts.map(account => [account.id, account.name]))
  for (const balance of input.balances) {
    const name = accountName.get(balance.accountId) ?? balance.accountId
    if (balance.opening.provenance.noAnchor || balance.opening.provenance.anchorDate === null || balance.opening.provenance.anchorDate > opening) {
      blockers.push(blocker('ANCHOR_MISSING', 'books', `${balance.accountId}:opening`, `${name} needs an opening balance anchor at or before ${opening}.`, null, false))
    }
    const closing = balance.closing.provenance
    if (closing.noAnchor || closing.daysFromAnchor > MISSING_DAYS) {
      blockers.push(blocker('ANCHOR_MISSING', 'books', `${balance.accountId}:closing`, `${name} needs a balance anchor within ${MISSING_DAYS} days of ${asOf}.`, null, false))
    } else if (closing.daysFromAnchor > FAR_DAYS) {
      warnings.push({
        code: 'ANCHOR_FAR', step: 'books', subjectKey: balance.accountId,
        message: `${name}'s nearest anchor is ${closing.daysFromAnchor} days from the as-of date.`, amountCents: null,
      })
    }
  }
  for (const check of input.rollForward) {
    if (check.ties) continue
    const name = accountName.get(check.accountId) ?? check.accountId
    const hint = check.signSuspicion ? ' The difference is about twice the activity; check the account amount sign.' : ''
    blockers.push(blocker(
      'ROLLFORWARD_BREAK', 'books', `${check.accountId}:${check.from}:${check.to}`,
      `${name}: opening ${(check.openingCents / 100).toFixed(2)} + activity ${(check.activityCents / 100).toFixed(2)} = ${(check.expectedClosingCents / 100).toFixed(2)}, but the closing anchor is ${(check.actualClosingCents / 100).toFixed(2)} (off by ${(check.differenceCents / 100).toFixed(2)}).${hint}`,
      Math.abs(check.differenceCents), true,
    ))
  }

  // ── Classify ─────────────────────────────────────────────────────────────
  // Non-offsettable: trigger on the line count, never the signed net, so two
  // opposite partial remainders (−€10 / +€10) cannot net to a silent pass.
  // The blocker keeps code 'UNCLASSIFIED' to preserve stored waiver keys, but
  // is non-waivable while any partial movement remainder or conflicting
  // movement allocation is present (so no wildcard waiver can clear it).
  const signedUnclassifiedCents = input.bucketTotals.UNCLASSIFIED ?? 0
  const fromWarnings = (code: 'PARTIAL_MOVEMENT_REMAINDER' | 'CONFLICTING_MOVEMENT_ALLOCATION') => {
    const hits = input.classifyWarnings.filter(warning => warning.code === code)
    return { count: hits.length, absCents: sumCents(hits.map(warning => Math.abs(warning.amountCents ?? 0))) }
  }
  const partialRemainders = input.partialMovementRemainders ?? fromWarnings('PARTIAL_MOVEMENT_REMAINDER')
  const conflictingAllocations = input.conflictingMovementAllocations ?? fromWarnings('CONFLICTING_MOVEMENT_ALLOCATION')
  let unclassified = input.unclassified ?? {
    count: signedUnclassifiedCents !== 0 ? 1 : 0,
    absCents: Math.abs(signedUnclassifiedCents),
  }
  if (!input.unclassified) {
    // Fallback only: partial/conflict warning lines are unclassified lines by
    // construction, so never let a zero signed net hide them from the blocker.
    const flaggedAbs = partialRemainders.absCents + conflictingAllocations.absCents
    const flaggedCount = partialRemainders.count + conflictingAllocations.count
    if (flaggedCount > unclassified.count || flaggedAbs > unclassified.absCents) {
      unclassified = {
        count: Math.max(unclassified.count, flaggedCount),
        absCents: Math.max(unclassified.absCents, flaggedAbs),
      }
    }
  }
  if (unclassified.count > 0) {
    const waivable = partialRemainders.count === 0 && conflictingAllocations.count === 0
    // No currency symbol: amounts are cents in the set's own currency, which
    // the blocker does not carry. Waivable language appears only when waivable.
    const plain = (cents: Cents) => (cents / 100).toFixed(2)
    const notes: string[] = []
    if (partialRemainders.count > 0) {
      notes.push(` Includes ${partialRemainders.count} partial movement remainder line(s) (${plain(partialRemainders.absCents)} gross) that must be separately supported or corrected before issuing.`)
    }
    if (conflictingAllocations.count > 0) {
      notes.push(` Includes ${conflictingAllocations.count} conflicting movement allocation line(s) (${plain(conflictingAllocations.absCents)} gross) that must be corrected (allocation or match) before issuing.`)
    }
    const tail = waivable ? ' It prints separately when waived.' : ' It cannot be waived.'
    blockers.push(blocker(
      'UNCLASSIFIED', 'classify', 'unclassified',
      `${plain(unclassified.absCents)} of activity across ${unclassified.count} line(s) has no statement line.${notes.join('')}${tail}`,
      unclassified.absCents, waivable, unclassified.count,
    ))
  }
  const transfersCents = (input.bucketTotals.TRANSFER ?? 0) + (input.bucketTotals.CARD_PAYMENT ?? 0)
  if (transfersCents !== 0) {
    blockers.push(blocker('TRANSFER_RESIDUAL', 'classify', 'transfers', `Transfers and card payments do not net to zero across in-scope accounts ($${(transfersCents / 100).toFixed(2)}); money entered or left the scope, or a leg is misfiled.`, Math.abs(transfersCents), true))
  }

  // ── Assets & debts ───────────────────────────────────────────────────────
  const propertyWithRows = new Set(rows.map(row => row.workspaceId).filter((id): id is string => id !== null))
  const registerWorkspaces = new Set((input.fixedAssets ?? []).map(asset => asset.workspaceId))
  for (const property of properties) {
    if (!propertyWithRows.has(property.workspaceId)) continue
    // Single-source: a register asset is the confirmed cost basis here.
    if (registerWorkspaces.has(property.workspaceId)) continue
    const cost = latestItemValue(balanceItems, 'FIXED_ASSET_COST', asOf, { workspaceId: property.workspaceId })
    if (cost.itemId === null) {
      blockers.push(blocker('FIXED_ASSET_MISSING', 'assets_debts', property.workspaceId, `${property.name} has ledger activity but no confirmed cost basis.`, null, true))
    }
  }
  for (const debt of debts) {
    if (debt.status === 'PAID_OFF') continue
    for (const [label, target] of [['opening', opening], ['closing', asOf]] as const) {
      const nearest = nearestDebtBalance(debt, target)
      if (nearest.noBalance || (nearest.daysFromTarget ?? 0) > MISSING_DAYS) {
        blockers.push(blocker('DEBT_BALANCE_MISSING', 'assets_debts', `${debt.id}:${label}`, `${debt.creditor} needs a dated balance near ${target}.`, null, false))
      } else if ((nearest.daysFromTarget ?? 0) > FAR_DAYS) {
        warnings.push({
          code: 'DEBT_BALANCE_FAR', step: 'assets_debts', subjectKey: debt.id,
          message: `${debt.creditor}'s nearest balance (${nearest.date}) is ${nearest.daysFromTarget} days from ${label === 'closing' ? 'the as-of date' : 'the prior year-end'}.`,
          amountCents: null,
        })
      }
    }
  }

  // ── Review ───────────────────────────────────────────────────────────────
  const differenceCents = input.balanceSheet.unreconciledDifferenceCents
  if (differenceCents !== 0) {
    blockers.push(blocker('EQUITY_DIFFERENCE', 'review', 'equity', `The equity tie is off by $${(Math.abs(differenceCents) / 100).toFixed(2)}; it prints as "Unreconciled difference" and needs a signed explanation.`, Math.abs(differenceCents), true))
  }

  // ── Warnings from the classifier and the balance sheet ───────────────────
  for (const warning of input.classifyWarnings) {
    warnings.push({
      code: warning.code,
      step: WARNING_STEP[warning.code],
      subjectKey: warning.subjectKey,
      message: warning.message,
      amountCents: warning.amountCents,
    })
  }
  for (const account of input.balanceSheet.accounts) {
    if (account.kind === 'CASH' && account.balanceCents < 0) {
      warnings.push({
        code: 'OVERDRAFT', step: 'review', subjectKey: account.accountId,
        message: `${account.accountName} shows a negative balance of ${(account.balanceCents / 100).toFixed(2)} at ${asOf}.`, amountCents: Math.abs(account.balanceCents),
      })
    }
  }
  if (input.balanceSheet.warnings.includes('PRINCIPAL_NOT_RECORDED')) {
    warnings.push({
      code: 'PRINCIPAL_NOT_RECORDED', step: 'assets_debts', subjectKey: 'debts',
      message: 'Debt balances moved but no loan-principal activity exists; principal may be booked as interest expense.', amountCents: null,
    })
  }
  if (input.balanceSheet.warnings.includes('DEPOSIT_MISMATCH')) {
    warnings.push({
      code: 'DEPOSIT_MISMATCH', step: 'assets_debts', subjectKey: 'deposits',
      message: 'Ledger deposit activity and the active lease deposits do not agree.', amountCents: null,
    })
  }
  if (input.balanceSheet.warnings.includes('ESCROW_NEGATIVE')) {
    const negative = (input.balanceSheet.escrowReserves ?? []).filter(row => row.balanceCents < 0)
    for (const row of negative) {
      warnings.push({
        code: 'ESCROW_NEGATIVE', step: 'assets_debts', subjectKey: row.debtId,
        message: `${row.creditor} escrow reserve is negative (${(row.balanceCents / 100).toFixed(2)}); disbursements exceed recorded escrow — check for a missing contribution or opening balance.`,
        amountCents: Math.abs(row.balanceCents),
      })
    }
  }
  if (input.balanceSheet.warnings.includes('ESCROW_ANCHOR_MISMATCH')) {
    for (const row of input.balanceSheet.escrowAnchorMismatches ?? []) {
      warnings.push({
        code: 'ESCROW_ANCHOR_MISMATCH', step: 'assets_debts', subjectKey: row.debtId,
        message: `${row.creditor} escrow reserve at ${row.anchorDate} differs from the servicer balance: ledger ${(row.computedBalanceCents / 100).toFixed(2)} vs servicer ${(row.servicerBalanceCents / 100).toFixed(2)} (difference ${(row.mismatchCents / 100).toFixed(2)}); check for a missing or misdated escrow entry.`,
        amountCents: Math.abs(row.mismatchCents),
      })
    }
  }

  // ── Waivers ──────────────────────────────────────────────────────────────
  const waiverByKey = new Map(input.waivers.map(waiver => [`${waiver.code}\u0000${waiver.subjectKey}`, waiver]))
  const steps = {} as Record<StatementStep, ReadinessStepState>
  for (const step of STATEMENT_STEPS) steps[step] = { blockers: [], warnings: [] }
  for (const item of blockers) {
    const waiver = item.waivable ? waiverByKey.get(`${item.code}\u0000${item.subjectKey}`) ?? waiverByKey.get(`${item.code}\u0000*`) : undefined
    steps[item.step].blockers.push({ ...item, waived: Boolean(waiver), waiverExplanation: waiver?.explanation ?? null })
  }
  for (const warning of warnings) steps[warning.step].warnings.push(warning)
  for (const step of STATEMENT_STEPS) {
    steps[step].warnings.sort((a, b) => a.code.localeCompare(b.code) || Math.abs(b.amountCents ?? 0) - Math.abs(a.amountCents ?? 0))
  }
  const ready = STATEMENT_STEPS.every(step => steps[step].blockers.every(item => item.waived))

  // ── nextActions: one per blocker code, ordered by step then impact ───────
  const nextActions = buildNextActions(steps, input, accountName)

  return { ready, steps, nextActions }
}

function buildNextActions(
  steps: Record<StatementStep, ReadinessStepState>,
  input: ReadinessInput,
  accountName: Map<string, string>,
): NextAction[] {
  const actions: NextAction[] = []
  for (const step of STATEMENT_STEPS) {
    const open = steps[step].blockers.filter(item => !item.waived)
    const byCode = new Map<string, typeof open>()
    for (const item of open) {
      const list = byCode.get(item.code) ?? []
      list.push(item)
      byCode.set(item.code, list)
    }
    for (const [code, items] of byCode) {
      const top = [...items].sort((a, b) => Math.abs(b.amountCents ?? 0) - Math.abs(a.amountCents ?? 0)).slice(0, 3)
      const names = top.map(item => describeSubject(item.subjectKey, code, input, accountName))
      const total = sumCents(items.map(item => item.amountCents ?? 0))
      actions.push({
        code,
        step,
        action: ACTION_TEXT[code as StatementBlockerCode] ?? `Resolve ${code}.`,
        reason: items.length === 1 ? items[0].message : `${items.length} items: ${names.join('; ')}${items.length > 3 ? `; +${items.length - 3} more` : ''}.`,
        evidence: EVIDENCE[code as StatementBlockerCode] ?? [],
        resolution: code === 'EQUITY_DIFFERENCE' || code === 'ROLLFORWARD_BREAK' ? 'mcp_review' : 'user_or_app',
        amountCents: total,
      })
    }
  }
  return actions.sort((a, b) => STATEMENT_STEPS.indexOf(a.step) - STATEMENT_STEPS.indexOf(b.step) || Math.abs(b.amountCents ?? 0) - Math.abs(a.amountCents ?? 0) || a.code.localeCompare(b.code))
}

function describeSubject(subjectKey: string, code: string, input: ReadinessInput, accountName: Map<string, string>): string {
  const accountId = subjectKey.split(':')[0]
  if (['COVERAGE_GAP', 'ANCHOR_MISSING', 'ANCHOR_CONFLICT', 'ROLLFORWARD_BREAK'].includes(code)) {
    const suffix = subjectKey.split(':').slice(1).join(' ')
    return `${accountName.get(accountId) ?? accountId}${suffix ? ` ${suffix}` : ''}`
  }
  if (code === 'DEBT_BALANCE_MISSING') {
    const debt = input.debts.find(candidate => candidate.id === accountId)
    return `${debt?.creditor ?? accountId} ${subjectKey.split(':')[1] ?? ''}`.trim()
  }
  if (code === 'FIXED_ASSET_MISSING') {
    return input.properties.find(property => property.workspaceId === subjectKey)?.name ?? subjectKey
  }
  return subjectKey
}

const ACTION_TEXT: Partial<Record<StatementBlockerCode, string>> = {
  SCOPE_INCOMPLETE: 'Complete the statement scope: entity, accounts and a month-end as-of date.',
  MULTI_CURRENCY: 'Reduce the set to one currency.',
  COVERAGE_GAP: 'Provide statements or a zero-activity confirmation for the named account-months.',
  ANCHOR_MISSING: 'Enter opening and closing balance anchors with evidence for the named accounts.',
  ANCHOR_CONFLICT: 'Resolve the conflicting anchors for the named account and date.',
  ROLLFORWARD_BREAK: 'Find the missing or duplicate imports behind the named roll-forward breaks.',
  UNCLASSIFIED: 'Classify the unclassified activity or map its categories to statement roles.',
  TRANSFER_RESIDUAL: 'Resolve transfers that do not net to zero: confirm the counterpart or classify the owner decision.',
  FIXED_ASSET_MISSING: 'Confirm cost basis, improvements and accumulated depreciation for the named properties.',
  DEBT_BALANCE_MISSING: 'Enter dated debt balances near the prior year-end and the as-of date.',
  EQUITY_DIFFERENCE: 'Review the difference attribution and either fix the named accounts, debts or properties or document a waiver.',
}

const EVIDENCE: Partial<Record<StatementBlockerCode, string[]>> = {
  SCOPE_INCOMPLETE: ['Owner-stated entity name and in-scope accounts; month-end as-of date.'],
  MULTI_CURRENCY: ['Single-currency account selection.'],
  COVERAGE_GAP: ['Statement, or an explicit zero-activity confirmation, for the named account-months.'],
  ANCHOR_MISSING: ['Opening and closing statement balances with an evidence note.'],
  ANCHOR_CONFLICT: ['Which of the two balances is correct.'],
  ROLLFORWARD_BREAK: ['Missing or duplicate imports in the named accounts.'],
  UNCLASSIFIED: ['Category or statement role for the named rows.'],
  TRANSFER_RESIDUAL: ['The counterpart leg, or an owner draw/contribution decision.'],
  FIXED_ASSET_MISSING: ['Cost, improvements and accumulated depreciation (e.g. Form 4562) for the named properties.'],
  DEBT_BALANCE_MISSING: ['A dated debt statement near the named dates.'],
  EQUITY_DIFFERENCE: ['The difference attribution: roll-forward, transfers, unclassified, debt, deposits, fixed assets, other items.'],
}
