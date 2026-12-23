import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  accountFindMany: vi.fn(),
  transactionFindMany: vi.fn(),
  transactionAggregate: vi.fn(),
  transactionCount: vi.fn(),
  categorizationRuleCount: vi.fn(),
  categoryGroupFindMany: vi.fn(),
  projectFindMany: vi.fn(),
  financialReviewFindFirst: vi.fn(),
  getPerCurrencySummary: vi.fn(),
  getObservedCoverage: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    account: { findMany: mocks.accountFindMany },
    transaction: {
      findMany: mocks.transactionFindMany,
      aggregate: mocks.transactionAggregate,
      count: mocks.transactionCount,
    },
    categorizationRule: { count: mocks.categorizationRuleCount },
    categoryGroup: { findMany: mocks.categoryGroupFindMany },
    project: { findMany: mocks.projectFindMany },
    financialReview: { findFirst: mocks.financialReviewFindFirst },
    agentUsage: { create: vi.fn(), aggregate: vi.fn() },
  },
}))
vi.mock('@/lib/domain/currency-summary', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/domain/currency-summary')>()),
  getPerCurrencySummary: mocks.getPerCurrencySummary,
}))
vi.mock('@/lib/domain/observed-coverage', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/domain/observed-coverage')>()),
  getObservedCoverage: mocks.getObservedCoverage,
}))

import {
  describeAccount,
  formatAccountLabel,
  normalizeAccountFilter,
  resolveAccountFilter,
} from '@/lib/agent/account-identity'
import {
  FINANCE_TOOLS,
  aggregate_transactions,
  compare_periods,
  get_accounts,
  get_review_summary,
  query_transactions,
} from '@/lib/agent/finance-tools'
import { buildSnapshot } from '@/lib/agent/omni-agent'
import { buildOmniSystemPrompt } from '@/lib/agent/prompts/omni'

const checkingUsd = { id: 'acc-1', name: 'Checking', currency: 'USD', type: 'CHECKING', archivedAt: null }
const checkingEur = { id: 'acc-2', name: 'Checking', currency: 'EUR', type: 'CHECKING', archivedAt: new Date('2025-06-01') }
const savings = { id: 'acc-3', name: 'Savings', currency: 'USD', type: 'SAVINGS', archivedAt: null }
const owned = [checkingUsd, checkingEur, savings]

const txRow = (account: { id: string; name: string; currency: string }, amount: number, date = '2025-01-01') => ({
  date: new Date(date),
  amount,
  description: 'Coffee',
  notes: null,
  tags: [],
  category: null,
  categoryRef: { name: 'Food', group: { name: 'Expenses' } },
  payee: null,
  account,
  project: null,
  splits: [],
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe('account identity resolution (pure)', () => {
  it('resolves a single unambiguous name to its id, including archived accounts', () => {
    expect(resolveAccountFilter(owned, { accountNames: ['Savings'] }))
      .toEqual({ ok: true, accountIds: ['acc-3'] })
  })

  it('clarifies a single ambiguous name with candidate ids and statuses, returning no ids', () => {
    const result = resolveAccountFilter(owned, { accountNames: ['Checking'] })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.ambiguousName).toBe('Checking')
      expect(result.candidates?.map(c => c.id)).toEqual(['acc-1', 'acc-2'])
      expect(result.message).toContain('acc-1')
      expect(result.message).toContain('acc-2')
      expect(result.message).toContain('active')
      expect(result.message).toContain('archived')
      expect(result.message).toContain('No transactions were queried')
    }
  })

  it('treats repeated identical names as a single ambiguous lookup', () => {
    const result = resolveAccountFilter(owned, { accountNames: ['Checking', 'Checking'] })
    expect(result.ok).toBe(false)
  })

  it('supports an explicit id even when the name is duplicated', () => {
    expect(resolveAccountFilter(owned, { accountIds: ['acc-2'] }))
      .toEqual({ ok: true, accountIds: ['acc-2'] })
  })

  it('supports explicit multi-account ids and multi-name queries (union by id)', () => {
    expect(resolveAccountFilter(owned, { accountIds: ['acc-1', 'acc-3'] }))
      .toEqual({ ok: true, accountIds: ['acc-1', 'acc-3'] })
    // Both "Checking" accounts plus Savings: explicit multi is not blocked,
    // and downstream grouping by id keeps them distinct.
    expect(resolveAccountFilter(owned, { accountNames: ['Checking', 'Savings'] }))
      .toEqual({ ok: true, accountIds: ['acc-1', 'acc-2', 'acc-3'] })
  })

  it('rejects unknown names and unknown ids without partial results', () => {
    const byName = resolveAccountFilter(owned, { accountNames: ['Checking', 'Nope'] })
    expect(byName.ok).toBe(false)
    if (!byName.ok) expect(byName.message).toContain('"Nope"')

    const byId = resolveAccountFilter(owned, { accountIds: ['acc-1', 'missing'] })
    expect(byId.ok).toBe(false)
    if (!byId.ok) expect(byId.message).toContain('missing')
  })

  it('means all owned accounts when no filter is given', () => {
    expect(resolveAccountFilter(owned, {})).toEqual({ ok: true, accountIds: undefined })
  })

  it('always formats labels with the id when known', () => {
    expect(formatAccountLabel(checkingUsd)).toBe('Checking [id: acc-1]')
    expect(formatAccountLabel(savings)).toBe('Savings [id: acc-3]')
    expect(formatAccountLabel({ id: null, name: 'Checking' })).toBe('Checking')
    expect(describeAccount(checkingEur)).toBe('Checking [id: acc-2, EUR, CHECKING, archived]')
  })

  it('normalizes filters by trimming and deduping', () => {
    expect(normalizeAccountFilter({ accountIds: ['acc-1', 'acc-1', ''], accountNames: [' Checking ', 'Checking'] }))
      .toEqual({ accountIds: ['acc-1'], accountNames: ['Checking'] })
  })
})

describe('finance tools group by account id', () => {
  it('aggregate by account keeps same-name accounts on separate lines', async () => {
    mocks.transactionFindMany.mockResolvedValue([
      txRow({ id: 'acc-1', name: 'Checking', currency: 'USD' }, -10),
      txRow({ id: 'acc-1', name: 'Checking', currency: 'USD' }, -5, '2025-01-02'),
      txRow({ id: 'acc-2', name: 'Checking', currency: 'USD' }, -100, '2025-01-03'),
    ])

    const out = await aggregate_transactions('user-1', { groupBy: 'account' })
    expect(out).toContain('Checking [id: acc-1] (USD): -15.00')
    expect(out).toContain('Checking [id: acc-2] (USD): -100.00')
  })

  it('compare_periods by account keeps same-name accounts distinct', async () => {
    mocks.transactionFindMany
      .mockResolvedValueOnce([txRow({ id: 'acc-1', name: 'Checking', currency: 'USD' }, -10)])
      .mockResolvedValueOnce([
        txRow({ id: 'acc-1', name: 'Checking', currency: 'USD' }, -30),
        txRow({ id: 'acc-2', name: 'Checking', currency: 'USD' }, -7),
      ])

    const out = await compare_periods('user-1', {
      periodA: { dateFrom: '2025-01-01', dateTo: '2025-01-31', label: 'Jan' },
      periodB: { dateFrom: '2025-02-01', dateTo: '2025-02-28', label: 'Feb' },
      groupBy: 'account',
    })
    expect(out).toContain('Checking [id: acc-1] (USD)')
    expect(out).toContain('Checking [id: acc-2] (USD)')
    expect(out).toContain('-30.00')
    expect(out).toContain('-7.00')
  })

  it('query_transactions always labels rows with the account id', async () => {
    mocks.transactionFindMany.mockResolvedValue([
      txRow({ id: 'acc-1', name: 'Checking', currency: 'USD' }, -10),
      txRow({ id: 'acc-1', name: 'Checking', currency: 'USD' }, -11, '2025-01-02'),
      txRow({ id: 'acc-2', name: 'Checking', currency: 'EUR' }, -20),
      txRow({ id: 'acc-3', name: 'Savings', currency: 'USD' }, -30),
    ])

    const out = await query_transactions('user-1', {})
    expect(out).toContain('Checking [id: acc-1]')
    expect(out).toContain('Checking [id: acc-2]')
    expect(out).toContain('Savings [id: acc-3]')
  })
})

describe('finance tools clarify ambiguous single-account names', () => {
  it('aggregate with one ambiguous name returns clarification and queries no transactions', async () => {
    mocks.accountFindMany.mockResolvedValue([checkingUsd, checkingEur])

    const out = await aggregate_transactions('user-1', { groupBy: 'category', accountNames: ['Checking'] })
    expect(out).toContain('Ambiguous account name "Checking"')
    expect(out).toContain('acc-1')
    expect(out).toContain('acc-2')
    expect(out).toContain('No transactions were queried')
    expect(mocks.transactionFindMany).not.toHaveBeenCalled()
  })

  it('query with an explicit account id proceeds despite duplicate names and filters by id', async () => {
    mocks.accountFindMany.mockResolvedValue([checkingUsd])
    mocks.transactionFindMany.mockResolvedValue([
      txRow({ id: 'acc-1', name: 'Checking', currency: 'USD' }, -10),
    ])

    const out = await query_transactions('user-1', { accountIds: ['acc-1'] })
    expect(out).toContain('Checking')
    expect(out).not.toContain('Ambiguous')
    const where = mocks.transactionFindMany.mock.calls[0][0].where
    expect(where.account).toEqual({ userId: 'user-1', id: { in: ['acc-1'] } })
  })

  it('query with explicit multi-account names proceeds and filters by resolved ids', async () => {
    mocks.accountFindMany.mockResolvedValue(owned)
    mocks.transactionFindMany.mockResolvedValue([])

    const out = await query_transactions('user-1', { accountNames: ['Checking', 'Savings'] })
    expect(out).toBe('No transactions matched.')
    const where = mocks.transactionFindMany.mock.calls[0][0].where
    expect(where.account.id).toEqual({ in: ['acc-1', 'acc-2', 'acc-3'] })
  })

  it('query with an unknown account id returns an error and queries no transactions', async () => {
    mocks.accountFindMany.mockResolvedValue([])

    const out = await query_transactions('user-1', { accountIds: ['nope'] })
    expect(out).toContain('No owned account found for account id(s): nope')
    expect(mocks.transactionFindMany).not.toHaveBeenCalled()
  })
})

describe('get_accounts reports ledger totals per id, never bank balances', () => {
  it('sums by account id (not name), shows id/status, and never says balance', async () => {
    mocks.accountFindMany.mockResolvedValue([
      { ...checkingUsd, lastImportAt: new Date('2025-01-10'), _count: { transactions: 2 } },
      { ...checkingEur, lastImportAt: null, _count: { transactions: 1 } },
    ])
    mocks.transactionAggregate
      .mockResolvedValueOnce({ _sum: { amount: -15 } })
      .mockResolvedValueOnce({ _sum: { amount: 40 } })

    const out = await get_accounts('user-1')
    expect(out).toContain('Checking [id: acc-1, USD, CHECKING, active]')
    expect(out).toContain('Checking [id: acc-2, EUR, CHECKING, archived]')
    expect(out).toContain('ledger total: -15.00 USD')
    expect(out).toContain('ledger total: 40.00 EUR')
    expect(out.toLowerCase()).not.toContain('balance:')
    expect(mocks.transactionAggregate.mock.calls[0][0].where).toMatchObject({ accountId: 'acc-1' })
    expect(mocks.transactionAggregate.mock.calls[1][0].where).toMatchObject({ accountId: 'acc-2' })
  })
})

describe('get_review_summary account identity', () => {
  const range = { dateFrom: '2026-12-01', dateTo: '2026-12-31' }

  it('returns a JSON clarification with candidate ids for a single ambiguous name', async () => {
    mocks.accountFindMany.mockResolvedValue([checkingUsd, checkingEur])

    const data = JSON.parse(await get_review_summary('user-1', { ...range, accountNames: ['Checking'] }))
    expect(data.error).toContain('Ambiguous account name "Checking"')
    expect(data.ambiguousAccountName).toBe('Checking')
    expect(data.candidates).toEqual([
      { id: 'acc-1', name: 'Checking', currency: 'USD', type: 'CHECKING', status: 'active' },
      { id: 'acc-2', name: 'Checking', currency: 'EUR', type: 'CHECKING', status: 'archived' },
    ])
    expect(mocks.getPerCurrencySummary).not.toHaveBeenCalled()
  })

  it('accepts explicit account ids and reports id/status per account', async () => {
    mocks.accountFindMany.mockResolvedValue([checkingEur])
    mocks.getPerCurrencySummary.mockResolvedValue({ totals: [], truncated: false })
    mocks.getObservedCoverage.mockResolvedValue([])
    mocks.financialReviewFindFirst.mockResolvedValue(null)

    const data = JSON.parse(await get_review_summary('user-1', { ...range, accountIds: ['acc-2'] }))
    expect(data.accounts).toEqual([
      { id: 'acc-2', name: 'Checking', currency: 'EUR', status: 'archived' },
    ])
    expect(mocks.getPerCurrencySummary).toHaveBeenCalledWith(
      expect.anything(),
      'user-1',
      { accountIds: ['acc-2'], periodStart: range.dateFrom, periodEnd: range.dateTo },
    )
  })
})

describe('snapshot and tool schemas', () => {
  it('snapshot lists account ids and statuses', async () => {
    mocks.transactionCount.mockResolvedValue(3)
    mocks.accountFindMany.mockResolvedValue(owned)
    mocks.categorizationRuleCount.mockResolvedValue(0)
    mocks.categoryGroupFindMany.mockResolvedValue([])
    mocks.transactionAggregate.mockResolvedValue({
      _min: { date: new Date('2025-01-01') },
      _max: { date: new Date('2025-01-03') },
    })
    mocks.projectFindMany.mockResolvedValue([])

    const snapshot = await buildSnapshot('user-snapshot-identity')
    expect(snapshot).toContain('Checking [id: acc-1, USD, CHECKING, active]')
    expect(snapshot).toContain('Checking [id: acc-2, EUR, CHECKING, archived]')
    expect(snapshot).toContain('Savings [id: acc-3, USD, SAVINGS, active]')
  })

  it('exposes accountIds on account-filtered tools and ledger-total wording on get_accounts', () => {
    const byName = Object.fromEntries(FINANCE_TOOLS.map(t => [t.function.name, t.function]))
    for (const tool of ['query_transactions', 'aggregate_transactions', 'get_time_series', 'get_review_summary']) {
      const properties = byName[tool].parameters?.properties as Record<string, unknown> | undefined
      expect(properties?.accountIds, tool).toBeDefined()
      expect(properties?.accountNames, tool).toBeDefined()
    }
    expect(byName.get_accounts.description).toMatch(/ledger total/i)
    expect(byName.get_accounts.description).toMatch(/never a bank balance/i)
  })

  it('prompt forbids calling ledger totals bank balances and requires id clarification', () => {
    const prompt = buildOmniSystemPrompt({ snapshot: '', history: '' })
    expect(prompt).toMatch(/never a bank balance/i)
    expect(prompt).toMatch(/account id/i)
    expect(prompt).toMatch(/archived/i)
  })
})
