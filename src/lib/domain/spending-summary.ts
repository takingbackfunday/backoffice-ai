import { expandLedgerLine } from '@/lib/ledger/ledger-lines'
import { money } from '@/lib/money'
import { centsFromDecimal, centsToString } from '@/lib/tax-close/types'
import { getUserBusinessType, type BusinessType } from '@/lib/business-type'
import { isBusiness } from '@/lib/assignments'
import { getRate } from '@/lib/fx'
import { invalid } from './errors'
import { day, ownedAccounts, type Scope, type Tx } from './scope'
import { loadRows, type BankRecord } from './records'
import { operatingLine } from './treatment'

/**
 * Stage C C4 (HA-C2): personal spending & FX explanations. Read-only.
 *
 * Default: per-currency totals in the original currencies, mirroring
 * `getPerCurrencySummary` — unlike currencies are never merged.
 *
 * Spending is separated from balance-sheet movements (transfers, card
 * settlements, loan principal) so "$1,000 debt outflow vs $200 interest
 * expense" reads correctly: principal repayments are not spending; the
 * interest portion of a debt payment is spending (it is an operating
 * expense line, broken out as `loanInterestOutflow` for explanation).
 *
 * Classification precedence per ledger line (mirrors `currency-summary`
 * plus the statement-role buckets; never infers from names, payees,
 * descriptions, or amounts):
 *
 *   1. Active security-deposit rows: counted in gross only, never in
 *      spending (held money is not an expense).
 *   2. Statement-role / debt-linked movements: TRANSFER → transfers,
 *      CARD_PAYMENT → card settlements, loan principal → loan principal,
 *      LOAN_PROCEEDS → loan proceeds, any other StatementRole →
 *      other non-spending. Loan principal is detected by
 *      `statementRole === 'LOAN_PRINCIPAL'`, a debt-split `debtId`
 *      (debt-split principal lines carry the debtId), or a
 *      `DebtPaymentRule.principalCategoryId`. Checked before personal /
 *      undecided so a movement keeps its label even when assigned to
 *      the PERSONAL project.
 *   3. Personal / undecided (business types only, mirroring
 *      `currency-summary`): PERSONAL lines → personalNet; null /
 *      UNATTRIBUTED → undecided. Neither is spending.
 *   4. Remaining operating lines → spending. Loan interest is the
 *      subset of spending on `DebtPaymentRule.interestCategoryId`
 *      categories.
 *
 * FX is explicit-only: when `targetCurrency` is supplied, each
 * foreign-currency entry is converted with `getRate(from, target,
 * rateMonth)` (ECB/Frankfurter monthly rates via `src/lib/fx.ts`,
 * carried forward by `fx.ts`) and returns
 * `{ rate, rateSource: 'ECB/Frankfurter', rateMonth }`. Missing rates
 * yield null converted values and `missingFx: true` — never a silent
 * 1:1. Same-currency entries need no conversion (`fx: null`,
 * converted = original). Money stays integer cents until the final
 * string boundary.
 */

export const FX_RATE_SOURCE = 'ECB/Frankfurter' as const

export type SpendingCategorySets = {
  principalCategoryIds?: ReadonlySet<string>
  interestCategoryIds?: ReadonlySet<string>
}

type CentsTotals = {
  grossIn: number
  grossOut: number
  count: number
  spendingIn: number
  spendingOut: number
  transferIn: number
  transferOut: number
  cardIn: number
  cardOut: number
  principalIn: number
  principalOut: number
  proceedsIn: number
  proceedsOut: number
  interestOut: number
  otherIn: number
  otherOut: number
  otherLines: number
  personal: number
  overhead: number
  undecided: number
  undecidedIn: number
  undecidedOut: number
}

export type SpendingFxMeta = {
  rate: number
  rateSource: typeof FX_RATE_SOURCE
  rateMonth: string
}

export type ConvertedTotals = {
  spendingInflow: string | null
  spendingOutflow: string | null
  transferInflow: string | null
  transferOutflow: string | null
  cardSettlementInflow: string | null
  cardSettlementOutflow: string | null
  loanPrincipalInflow: string | null
  loanPrincipalOutflow: string | null
  loanInterestOutflow: string | null
}

function blank(): CentsTotals {
  return {
    grossIn: 0, grossOut: 0, count: 0, spendingIn: 0, spendingOut: 0,
    transferIn: 0, transferOut: 0, cardIn: 0, cardOut: 0,
    principalIn: 0, principalOut: 0, proceedsIn: 0, proceedsOut: 0,
    interestOut: 0, otherIn: 0, otherOut: 0, otherLines: 0,
    personal: 0, overhead: 0, undecided: 0, undecidedIn: 0, undecidedOut: 0,
  }
}

/** Cents-level core shared by the pure summary and the DB + FX wrapper. */
export function summarizeSpendingCents(
  rows: BankRecord[],
  businessType: BusinessType | null,
  sets: SpendingCategorySets = {},
  truncated = false,
) {
  const totals = new Map<string, CentsTotals>()
  for (const row of rows) {
    const currency = row.account.currency
    const t = totals.get(currency) ?? blank()
    t.count++
    const splitMap = new Map(row.splits.map(s => [s.id, s]))
    const lines = expandLedgerLine({
      ...row, workspaceId: row.projectId, transactionId: row.id, date: day(row.date), amountCents: centsFromDecimal(row.amount),
      splits: row.splits.map(s => ({ ...s, workspaceId: s.projectId, amountCents: centsFromDecimal(s.amount) })),
    })
    const deposit = !!row.securityDepositEvent && !row.securityDepositEvent.reversedAt
    for (const line of lines) {
      const split = line.splitId ? splitMap.get(line.splitId) : undefined
      const role = (split ?? row).project?.accountingRole
      const statementRole = (split ? split.category : row.categoryRef)?.statementRole ?? null
      const categoryId = split ? split.categoryId : row.categoryId
      const amount = line.amountCents
      if (amount > 0) t.grossIn += amount
      else t.grossOut -= amount
      // Held/returned deposits are not spending; gross only.
      if (deposit) continue
      const isPrincipal = statementRole === 'LOAN_PRINCIPAL' || !!split?.debtId ||
        (!!categoryId && sets.principalCategoryIds?.has(categoryId))
      if (statementRole === 'TRANSFER') {
        if (amount > 0) t.transferIn += amount
        else t.transferOut -= amount
        continue
      }
      if (statementRole === 'CARD_PAYMENT') {
        if (amount > 0) t.cardIn += amount
        else t.cardOut -= amount
        continue
      }
      if (isPrincipal) {
        if (amount > 0) t.principalIn += amount
        else t.principalOut -= amount
        continue
      }
      if (statementRole === 'LOAN_PROCEEDS') {
        if (amount > 0) t.proceedsIn += amount
        else t.proceedsOut -= amount
        continue
      }
      if (statementRole) {
        if (amount > 0) t.otherIn += amount
        else t.otherOut -= amount
        t.otherLines++
        continue
      }
      if (isBusiness(businessType) && role === 'PERSONAL') { t.personal += amount; continue }
      if (isBusiness(businessType) && (!role || role === 'UNATTRIBUTED')) {
        t.undecided++
        if (amount > 0) t.undecidedIn += amount
        else t.undecidedOut -= amount
        continue
      }
      if (role === 'SHARED_OVERHEAD') t.overhead += amount
      if (!operatingLine(businessType, role, statementRole, deposit)) continue
      if (amount > 0) t.spendingIn += amount
      else {
        t.spendingOut -= amount
        if (categoryId && sets.interestCategoryIds?.has(categoryId)) t.interestOut -= amount
      }
    }
    totals.set(currency, t)
  }
  return [...totals].map(([currency, t]) => ({ currency, transactionCount: t.count, truncated, ...t }))
}

type CentsEntry = ReturnType<typeof summarizeSpendingCents>[number]

function toStrings(t: CentsEntry) {
  return {
    currency: t.currency,
    transactionCount: t.transactionCount,
    truncated: t.truncated,
    grossInflow: centsToString(t.grossIn),
    grossOutflow: centsToString(t.grossOut),
    spendingInflow: centsToString(t.spendingIn),
    spendingOutflow: centsToString(t.spendingOut),
    transferInflow: centsToString(t.transferIn),
    transferOutflow: centsToString(t.transferOut),
    cardSettlementInflow: centsToString(t.cardIn),
    cardSettlementOutflow: centsToString(t.cardOut),
    loanPrincipalInflow: centsToString(t.principalIn),
    loanPrincipalOutflow: centsToString(t.principalOut),
    loanProceedsInflow: centsToString(t.proceedsIn),
    loanProceedsOutflow: centsToString(t.proceedsOut),
    loanInterestOutflow: centsToString(t.interestOut),
    otherNonSpendingInflow: centsToString(t.otherIn),
    otherNonSpendingOutflow: centsToString(t.otherOut),
    otherNonSpendingLines: t.otherLines,
    personalNet: centsToString(t.personal),
    overheadNet: centsToString(t.overhead),
    undecidedLines: t.undecided,
    undecidedInflow: centsToString(t.undecidedIn),
    undecidedOutflow: centsToString(t.undecidedOut),
  }
}

/** Pure per-currency spending explanation (original currencies, no FX). */
export function summarizeSpending(
  rows: BankRecord[],
  businessType: BusinessType | null,
  sets: SpendingCategorySets = {},
  truncated = false,
) {
  return summarizeSpendingCents(rows, businessType, sets, truncated).map(toStrings)
}

/**
 * Apply an explicit FX rate (already fetched via `getRate`) to one
 * cents entry. Pure and unit-tested; never invents a 1:1 fallback.
 */
export function applyFxToTotal(total: CentsEntry, targetCurrency: string, rate: number | null, rateMonth: string) {
  const strings = toStrings(total)
  if (total.currency === targetCurrency) {
    return {
      fx: null as SpendingFxMeta | null,
      converted: {
        spendingInflow: strings.spendingInflow,
        spendingOutflow: strings.spendingOutflow,
        transferInflow: strings.transferInflow,
        transferOutflow: strings.transferOutflow,
        cardSettlementInflow: strings.cardSettlementInflow,
        cardSettlementOutflow: strings.cardSettlementOutflow,
        loanPrincipalInflow: strings.loanPrincipalInflow,
        loanPrincipalOutflow: strings.loanPrincipalOutflow,
        loanInterestOutflow: strings.loanInterestOutflow,
      } as ConvertedTotals,
      missingFx: false,
    }
  }
  if (rate == null) {
    return {
      fx: null as SpendingFxMeta | null,
      converted: {
        spendingInflow: null, spendingOutflow: null, transferInflow: null,
        transferOutflow: null, cardSettlementInflow: null, cardSettlementOutflow: null,
        loanPrincipalInflow: null, loanPrincipalOutflow: null, loanInterestOutflow: null,
      } as ConvertedTotals,
      missingFx: true,
    }
  }
  const conv = (cents: number) => centsToString(money(cents).times(rate).round().toNumber())
  return {
    fx: { rate, rateSource: FX_RATE_SOURCE, rateMonth } as SpendingFxMeta,
    converted: {
      spendingInflow: conv(total.spendingIn),
      spendingOutflow: conv(total.spendingOut),
      transferInflow: conv(total.transferIn),
      transferOutflow: conv(total.transferOut),
      cardSettlementInflow: conv(total.cardIn),
      cardSettlementOutflow: conv(total.cardOut),
      loanPrincipalInflow: conv(total.principalIn),
      loanPrincipalOutflow: conv(total.principalOut),
      loanInterestOutflow: conv(total.interestOut),
    } as ConvertedTotals,
    missingFx: false,
  }
}

export async function getSpendingSummary(
  db: Tx,
  userId: string,
  scope: Scope,
  options: { targetCurrency?: string | null } = {},
) {
  await ownedAccounts(db, userId, scope)
  const { rows, truncated } = await loadRows(db, userId, scope)
  const businessType = await getUserBusinessType(userId, db)
  const rules = await db.debtPaymentRule.findMany({
    where: { debt: { userId } },
    select: { principalCategoryId: true, interestCategoryId: true },
  })
  const cents = summarizeSpendingCents(rows, businessType, {
    principalCategoryIds: new Set(rules.map(r => r.principalCategoryId)),
    interestCategoryIds: new Set(rules.map(r => r.interestCategoryId)),
  }, truncated)
  const target = options.targetCurrency?.trim().toUpperCase() || null
  if (target && !/^[A-Z]{3}$/.test(target)) {
    throw invalid('Choose a three-letter currency for FX, such as USD or EUR.')
  }
  if (!target) {
    return {
      truncated, targetCurrency: null, rateMonth: null, rateSource: null as string | null,
      totals: cents.map(t => ({ ...toStrings(t), fx: null as SpendingFxMeta | null, converted: null as ConvertedTotals | null, missingFx: false })),
      missingCurrencies: [] as string[],
    }
  }
  const rateMonth = scope.periodStart.slice(0, 7)
  const missing = new Set<string>()
  const totals = []
  for (const t of cents) {
    const rate = t.currency === target ? 1 : await getRate(t.currency, target, rateMonth, db)
    const applied = applyFxToTotal(t, target, rate, rateMonth)
    if (applied.missingFx) missing.add(t.currency)
    totals.push({ ...toStrings(t), ...applied })
  }
  return {
    truncated, targetCurrency: target, rateMonth, rateSource: FX_RATE_SOURCE as string,
    totals, missingCurrencies: [...missing].sort(),
  }
}
