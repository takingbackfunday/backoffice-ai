import { randomUUID } from 'node:crypto'
import { afterAll, expect, it, vi } from 'vitest'
import { db, owner } from './postgres-fixture'
import { clearFxRateCache } from '@/lib/fx'
import { getSpendingSummary } from './spending-summary'
import { spendingFxEnabled } from './review-pilot'

afterAll(() => db.$disconnect())
afterAll(() => vi.unstubAllEnvs())

async function spendingFixture() {
  const f = await owner('personal')
  const group = await db.categoryGroup.create({ data: { userId: f.userId, name: 'Expenses', taxType: 'expense' } })
  const category = (name: string, statementRole?: 'TRANSFER' | 'CARD_PAYMENT' | 'LOAN_PRINCIPAL') =>
    db.category.create({ data: { userId: f.userId, groupId: group.id, name, ...(statementRole && { statementRole }) } })
  const [spendingCat, interestCat, transferCat, cardCat, principalRoleCat, principalRuleCat] =
    await Promise.all([category('Groceries'), category('Mortgage interest'), category('Account transfer', 'TRANSFER'),
      category('Credit card payment', 'CARD_PAYMENT'), category('Loan principal (tagged)', 'LOAN_PRINCIPAL'),
      category('Loan principal')])
  const debt = await db.debt.create({ data: { userId: f.userId, creditor: 'Bank', kind: 'TERM_LOAN', currency: 'USD' } })
  await db.debtPaymentRule.create({ data: {
    userId: f.userId, debtId: debt.id, scheduledPayment: '1000.00',
    principalCategoryId: principalRuleCat.id, interestCategoryId: interestCat.id,
  } })
  const eur = await f.account('Savings', 'EUR')
  const row = (amount: string, extra: Record<string, unknown> = {}) => db.transaction.create({
    data: { accountId: f.checking.id, date: new Date('2026-12-10'), rawData: {}, description: 'Bank entry',
      amount, duplicateHash: randomUUID(), ...extra },
  })
  await row('-200.00', { categoryId: interestCat.id }) // unsplit interest → spending
  await row('-500.00', { categoryId: transferCat.id })
  await row('500.00', { categoryId: transferCat.id })
  await row('-300.00', { categoryId: cardCat.id })
  await row('-1000.00', { categoryId: principalRoleCat.id }) // role-tagged principal
  await row('-1000.00', { splits: { create: [ // debt-split: principal carries debtId, interest does not
    { userId: f.userId, amount: '-800.00', categoryId: principalRuleCat.id, debtId: debt.id },
    { userId: f.userId, amount: '-200.00', categoryId: interestCat.id },
  ] } })
  await db.transaction.create({ data: { accountId: eur.id, date: new Date('2026-12-10'), rawData: {},
    description: 'Euro spending', amount: '-100.00', categoryId: spendingCat.id, duplicateHash: randomUUID() } })
  const scope = { accountIds: [f.checking.id, eur.id], periodStart: '2026-12-01', periodEnd: '2026-12-31' }
  return { ...f, eur, scope }
}

it('reports per-currency spending separated from transfers, card settlements and principal', async () => {
  const fx = await spendingFixture()
  const txBefore = await db.transaction.count({ where: { account: { userId: fx.userId } } })
  const result = await getSpendingSummary(db, fx.userId, fx.scope)
  expect(result.targetCurrency).toBeNull()
  expect(result.rateMonth).toBeNull()
  expect(result.rateSource).toBeNull()
  const byCurrency = new Map(result.totals.map(t => [t.currency, t]))
  expect(byCurrency.get('USD')).toMatchObject({
    transactionCount: 6, spendingOutflow: '400.00', loanInterestOutflow: '400.00',
    loanPrincipalOutflow: '1800.00', transferOutflow: '500.00', transferInflow: '500.00',
    cardSettlementOutflow: '300.00', fx: null, converted: null, missingFx: false,
  })
  expect(byCurrency.get('EUR')).toMatchObject({ transactionCount: 1, spendingOutflow: '100.00' })
  expect(result.missingCurrencies).toEqual([])
  // Read-only: no Transaction / split rows written.
  expect(await db.transaction.count({ where: { account: { userId: fx.userId } } })).toBe(txBefore)
  expect(await db.transactionSplit.count({ where: { userId: fx.userId } })).toBe(2)
})

it('converts only at an explicit ECB/Frankfurter rate and never falls back to 1:1', async () => {
  const fx = await spendingFixture()
  await db.fxRate.upsert({
    where: { month_base_quote: { month: '2026-12', base: 'EUR', quote: 'USD' } },
    create: { month: '2026-12', base: 'EUR', quote: 'USD', rate: '1.200000', isOfficial: true },
    update: { rate: '1.200000', isOfficial: true },
  })
  clearFxRateCache()
  const converted = await getSpendingSummary(db, fx.userId, fx.scope, { targetCurrency: 'USD' })
  expect(converted).toMatchObject({ targetCurrency: 'USD', rateMonth: '2026-12', rateSource: 'ECB/Frankfurter' })
  const byCurrency = new Map(converted.totals.map(t => [t.currency, t]))
  expect(byCurrency.get('EUR')).toMatchObject({
    fx: { rate: 1.2, rateSource: 'ECB/Frankfurter', rateMonth: '2026-12' },
    missingFx: false, converted: { spendingOutflow: '120.00' },
  })
  expect(byCurrency.get('USD')).toMatchObject({ fx: null, missingFx: false, converted: { spendingOutflow: '400.00' } })
  expect(converted.missingCurrencies).toEqual([])
  // No GBP seed → every foreign leg is missing, converted nulls (never 1:1).
  clearFxRateCache()
  const missing = await getSpendingSummary(db, fx.userId, fx.scope, { targetCurrency: 'GBP' })
  expect(missing.missingCurrencies).toEqual(['EUR', 'USD'])
  for (const t of missing.totals) {
    expect(t.fx).toBeNull()
    expect(t.missingFx).toBe(true)
    expect(t.converted?.spendingOutflow).toBeNull()
  }
  clearFxRateCache()
})

it('scopes to the owner and validates the FX currency format', async () => {
  const fx = await spendingFixture()
  const other = await owner('personal')
  await expect(getSpendingSummary(db, fx.userId,
    { ...fx.scope, accountIds: [other.checking.id] })).rejects.toMatchObject({ status: 404 })
  await expect(getSpendingSummary(db, fx.userId, fx.scope, { targetCurrency: 'US' }))
    .rejects.toMatchObject({ status: 400 })
  expect(spendingFxEnabled()).toBe(false)
  vi.stubEnv('REVIEW_SPENDING_FX_ENABLED', '1')
  expect(spendingFxEnabled()).toBe(true)
  vi.unstubAllEnvs()
})
