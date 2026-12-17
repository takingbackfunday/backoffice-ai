import { expect, it } from 'vitest'
import { money } from '@/lib/money'
import { applyFxToTotal, summarizeSpending, summarizeSpendingCents } from './spending-summary'
import type { BankRecord } from './records'

const date = new Date('2026-12-01')
const base = { date, account: { currency: 'USD' }, splits: [], workspace: { accountingRole: 'STANDARD' as const } }

const unsplit = (supersedes: Record<string, unknown>, amount: string) =>
  ({ ...base, id: `tx-${amount}-${Math.random()}`, amount: money(amount), ...supersedes }) as unknown as BankRecord

it('separates spending from transfers, card settlements and loan principal per currency', () => {
  const rows = [
    unsplit({ categoryId: 'cat-interest' }, '-200'), // interest expense → spending
    unsplit({ categoryRef: { statementRole: 'TRANSFER' } }, '-500'),
    unsplit({ categoryRef: { statementRole: 'TRANSFER' } }, '500'),
    unsplit({ categoryRef: { statementRole: 'CARD_PAYMENT' } }, '-300'),
    unsplit({ categoryRef: { statementRole: 'LOAN_PRINCIPAL' } }, '-1000'),
    unsplit({ categoryRef: { statementRole: 'LOAN_PROCEEDS' } }, '5000'),
    unsplit({ categoryRef: { statementRole: 'OWNER_DRAW' } }, '-100'),
    { ...base, id: 'tx-eur', account: { currency: 'EUR' }, amount: money('-100') } as unknown as BankRecord,
  ]
  const result = summarizeSpending(rows, 'personal', { interestCategoryIds: new Set(['cat-interest']) })
  expect(result).toMatchObject([
    {
      currency: 'USD', transactionCount: 7, spendingOutflow: '200.00', loanInterestOutflow: '200.00',
      transferOutflow: '500.00', transferInflow: '500.00', cardSettlementOutflow: '300.00',
      loanPrincipalOutflow: '1000.00', loanProceedsInflow: '5000.00', otherNonSpendingOutflow: '100.00',
      otherNonSpendingLines: 1, grossOutflow: '2100.00', grossInflow: '5500.00',
    },
    { currency: 'EUR', transactionCount: 1, spendingOutflow: '100.00' },
  ])
})

it('counts debt-split principal (debtId) separately from interest on the same payment', () => {
  const payment = {
    ...base, id: 'tx-debt', amount: money('-1000'),
    splits: [
      { id: 's-principal', sortOrder: 0, amount: money('-800'), workspace: { accountingRole: 'STANDARD' },
        categoryId: 'cat-principal', category: { statementRole: null }, debtId: 'debt-1' },
      { id: 's-interest', sortOrder: 1, amount: money('-200'), workspace: { accountingRole: 'STANDARD' },
        categoryId: 'cat-interest', category: { statementRole: null }, debtId: null },
    ],
  } as unknown as BankRecord
  expect(summarizeSpending([payment], 'property', { interestCategoryIds: new Set(['cat-interest']) }))
    .toMatchObject([{ spendingOutflow: '200.00', loanInterestOutflow: '200.00', loanPrincipalOutflow: '800.00' }])
  // Principal via rule category alone (no debtId, no statement role) is still principal.
  const rulePrincipal = {
    ...base, id: 'tx-rule', amount: money('-400'), categoryId: 'cat-principal',
    splits: [], workspace: { accountingRole: 'STANDARD' },
  } as unknown as BankRecord
  expect(summarizeSpending([rulePrincipal], 'property', { principalCategoryIds: new Set(['cat-principal']) }))
    .toMatchObject([{ spendingOutflow: '0.00', loanPrincipalOutflow: '400.00' }])
})

it('excludes personal and undecided lines from spending for business types', () => {
  const rows = [
    { ...base, id: 'tx-personal', amount: money('-100'), workspace: { accountingRole: 'PERSONAL' } },
    { ...base, id: 'tx-undecided', amount: money('-50'), workspace: null, workspaceId: null },
    { ...base, id: 'tx-standard', amount: money('-75'), workspace: { accountingRole: 'STANDARD' } },
    { ...base, id: 'tx-overhead', amount: money('-25'), workspace: { accountingRole: 'SHARED_OVERHEAD' } },
  ] as unknown as BankRecord[]
  expect(summarizeSpending(rows, 'property')).toMatchObject([{
    spendingOutflow: '100.00', personalNet: '-100.00', overheadNet: '-25.00',
    undecidedLines: 1, undecidedOutflow: '50.00',
  }])
  expect(summarizeSpending(rows, 'personal')).toMatchObject([{ spendingOutflow: '250.00', personalNet: '0.00' }])
})

it('never treats active deposit rows as spending', () => {
  const deposit = {
    ...base, id: 'tx-deposit', amount: money('-999'),
    securityDepositEvent: { id: 'dep-1', reversedAt: null },
  } as unknown as BankRecord
  expect(summarizeSpending([deposit], 'personal'))
    .toMatchObject([{ spendingOutflow: '0.00', grossOutflow: '999.00' }])
})

it('assembles explicit FX metadata without silent 1:1 fallbacks', () => {
  const cents = summarizeSpendingCents([
    { ...base, id: 'tx-fx', account: { currency: 'EUR' }, amount: money('-100') } as unknown as BankRecord,
  ], 'personal', {}, false)[0]
  // Same currency: no conversion needed.
  expect(applyFxToTotal(cents, 'EUR', 1, '2026-12')).toMatchObject({
    fx: null, missingFx: false, converted: { spendingOutflow: '100.00' },
  })
  // Explicit rate: converted + named source/period.
  expect(applyFxToTotal(cents, 'USD', 1.2, '2026-12')).toMatchObject({
    fx: { rate: 1.2, rateSource: 'ECB/Frankfurter', rateMonth: '2026-12' },
    missingFx: false, converted: { spendingOutflow: '120.00' },
  })
  // Missing rate: nulls, flagged — never 1:1.
  expect(applyFxToTotal(cents, 'USD', null, '2026-12')).toMatchObject({
    fx: null, missingFx: true, converted: { spendingOutflow: null },
  })
})
