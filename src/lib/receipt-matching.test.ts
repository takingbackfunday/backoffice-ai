import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReceiptStatus } from '@/generated/prisma/client'
import {
  matchReceiptTransactions,
  runUniqueReceiptAutoLinks,
  selectUniqueReceiptAutoLinks,
  toAutoLinkCandidateReceipt,
  toAutoLinkCandidateTx,
  type AutoLinkCandidateReceipt,
  type AutoLinkCandidateTx,
} from '@/lib/receipt-matching'

const mocks = vi.hoisted(() => ({
  txFindMany: vi.fn(),
  receiptFindMany: vi.fn(),
  receiptCount: vi.fn(),
  receiptUpdateMany: vi.fn(),
  lockQuery: vi.fn(),
  transaction: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    transaction: { findMany: mocks.txFindMany },
    receipt: { findMany: mocks.receiptFindMany },
    $transaction: mocks.transaction,
  },
}))

const tx = (id: string, overrides: Partial<AutoLinkCandidateTx> = {}): AutoLinkCandidateTx => ({
  id,
  amountCents: -6300,
  date: '2026-11-02',
  currency: 'EUR',
  ...overrides,
})

const receipt = (
  id: string,
  overrides: {
    status?: ReceiptStatus
    total?: unknown
    currency?: unknown
    date?: unknown
  } = {},
): AutoLinkCandidateReceipt => toAutoLinkCandidateReceipt({
  id,
  status: overrides.status ?? 'NEEDS_REVIEW',
  extractedData: {
    total: 'total' in overrides ? overrides.total : 63,
    currency: 'currency' in overrides ? overrides.currency : 'EUR',
    date: 'date' in overrides ? overrides.date : '2026-11-02',
  },
})

describe('toAutoLinkCandidateReceipt normalization', () => {
  it('parses numeric and string totals to positive integer cents', () => {
    expect(receipt('r1', { total: 63 }).totalCents).toBe(6300)
    expect(receipt('r1', { total: '63,00' }).totalCents).toBe(6300)
    expect(receipt('r1', { total: '63.00' }).totalCents).toBe(6300)
    expect(receipt('r1', { total: '1.234,56' }).totalCents).toBe(123456)
    expect(receipt('r1', { total: 63.005 }).totalCents).toBe(6301)
  })

  it.each([true, false, {}, [], null, undefined, Number.NaN, Number.POSITIVE_INFINITY, 0, -3, 'abc', ''])(
    'rejects invalid total %j',
    total => {
      expect(receipt('r1', { total }).totalCents).toBeNull()
    },
  )

  it('accepts only strict 3-letter ISO currencies after trim/uppercase', () => {
    expect(receipt('r1', { currency: 'EUR' }).currency).toBe('EUR')
    expect(receipt('r1', { currency: ' eur ' }).currency).toBe('EUR')
    expect(receipt('r1', { currency: 'gbp' }).currency).toBe('GBP')
    for (const currency of ['$', '€', '£', 'EURO', 'EU', 'E1', 123, null]) {
      expect(receipt('r1', { currency }).currency).toBeNull()
    }
  })

  it('accepts only calendar-valid YYYY-MM-DD dates', () => {
    expect(receipt('r1', { date: '2026-11-02' }).date).toBe('2026-11-02')
    for (const date of ['2026-02-30', '2026-13-01', '2026-11-02T00:00:00Z', '11/02/2026', null, 20261102]) {
      expect(receipt('r1', { date }).date).toBeNull()
    }
  })

  it('degrades non-object extractedData to null fields', () => {
    for (const extractedData of [null, 'junk', 42, [{ total: 63 }]]) {
      const candidate = toAutoLinkCandidateReceipt({ id: 'r1', status: 'READY', extractedData })
      expect(candidate).toEqual({ id: 'r1', status: 'READY', totalCents: null, date: null, currency: null })
    }
  })
})

describe('toAutoLinkCandidateTx', () => {
  it('normalizes signed cents, UTC day, and account currency', () => {
    expect(toAutoLinkCandidateTx({
      id: 't1',
      amount: '-63.00',
      date: new Date('2026-11-02T23:30:00Z'),
      currency: 'eur',
    })).toEqual({ id: 't1', amountCents: -6300, date: '2026-11-02', currency: 'EUR' })
    expect(toAutoLinkCandidateTx({
      id: 't2',
      amount: '63.00',
      date: new Date('2026-11-02T00:00:00Z'),
      currency: '$',
    }).currency).toBeNull()
  })
})

describe('selectUniqueReceiptAutoLinks', () => {
  it('links a unique €63 debit/expense pair', () => {
    expect(selectUniqueReceiptAutoLinks([tx('t1')], [receipt('r1')]))
      .toEqual([{ receiptId: 'r1', transactionId: 't1' }])
  })

  it('never links credits, zero entries, or non-positive receipt totals', () => {
    expect(selectUniqueReceiptAutoLinks([tx('t1', { amountCents: 6300 })], [receipt('r1')])).toEqual([])
    expect(selectUniqueReceiptAutoLinks([tx('t1', { amountCents: 0 })], [receipt('r1')])).toEqual([])
    const zeroReceipt: AutoLinkCandidateReceipt = { ...receipt('r1'), totalCents: 0 }
    expect(selectUniqueReceiptAutoLinks([tx('t1')], [zeroReceipt])).toEqual([])
  })

  it('requires strict currency equality', () => {
    expect(selectUniqueReceiptAutoLinks([tx('t1', { currency: 'GBP' })], [receipt('r1')])).toEqual([])
    expect(selectUniqueReceiptAutoLinks([tx('t1', { currency: null })], [receipt('r1')])).toEqual([])
    expect(selectUniqueReceiptAutoLinks([tx('t1')], [receipt('r1', { currency: null })])).toEqual([])
    expect(selectUniqueReceiptAutoLinks([tx('t1')], [receipt('r1', { currency: '€' })])).toEqual([])
  })

  it('allows ±1 cent and ±1 day, rejects beyond', () => {
    expect(selectUniqueReceiptAutoLinks([tx('t1', { amountCents: -6301 })], [receipt('r1')]))
      .toHaveLength(1)
    expect(selectUniqueReceiptAutoLinks([tx('t1', { amountCents: -6299 })], [receipt('r1')]))
      .toHaveLength(1)
    expect(selectUniqueReceiptAutoLinks([tx('t1', { amountCents: -6302 })], [receipt('r1')])).toEqual([])
    expect(selectUniqueReceiptAutoLinks([tx('t1', { date: '2026-11-03' })], [receipt('r1')]))
      .toHaveLength(1)
    expect(selectUniqueReceiptAutoLinks([tx('t1', { date: '2026-11-01' })], [receipt('r1')]))
      .toHaveLength(1)
    expect(selectUniqueReceiptAutoLinks([tx('t1', { date: '2026-11-04' })], [receipt('r1')])).toEqual([])
  })

  it('requires a valid receipt date and an eligible receipt status', () => {
    expect(selectUniqueReceiptAutoLinks([tx('t1')], [receipt('r1', { date: null })])).toEqual([])
    expect(selectUniqueReceiptAutoLinks([tx('t1')], [receipt('r1', { date: '2026-02-30' })])).toEqual([])
    for (const status of ['PROCESSING', 'INVOICED', 'FAILED'] as ReceiptStatus[]) {
      expect(selectUniqueReceiptAutoLinks([tx('t1')], [receipt('r1', { status })])).toEqual([])
    }
    expect(selectUniqueReceiptAutoLinks([tx('t1')], [receipt('r1', { status: 'READY' })])).toHaveLength(1)
  })

  it('rejects invalid totals handed straight to the selector', () => {
    for (const total of [true, Number.NaN, 0, -1] as unknown[]) {
      expect(selectUniqueReceiptAutoLinks([tx('t1')], [receipt('r1', { total })])).toEqual([])
    }
  })

  it('links zero when two €63 debits compete for one receipt (existing + new)', () => {
    expect(selectUniqueReceiptAutoLinks([tx('t-existing'), tx('t-new')], [receipt('r1')])).toEqual([])
  })

  it('links zero when two €63 receipts compete for one debit', () => {
    expect(selectUniqueReceiptAutoLinks([tx('t1')], [receipt('r1'), receipt('r2')])).toEqual([])
  })

  it('links zero on a bipartite chain r2–t2–r1–t1', () => {
    const transactions = [tx('t1', { date: '2026-11-01' }), tx('t2', { date: '2026-11-03' })]
    const receipts = [
      receipt('r1', { date: '2026-11-02' }),
      receipt('r2', { date: '2026-11-03' }),
    ]
    expect(selectUniqueReceiptAutoLinks(transactions, receipts)).toEqual([])
  })

  it('stays linear on duplicate-heavy universes (indexed, capped degrees)', () => {
    const duplicateTxs = Array.from({ length: 500 }, (_, i) => tx(`t-dup-${i}`))
    const duplicateReceipts = Array.from({ length: 500 }, (_, i) => receipt(`r-dup-${i}`))
    expect(selectUniqueReceiptAutoLinks(duplicateTxs, duplicateReceipts)).toEqual([])

    const manyTxs = Array.from({ length: 500 }, (_, i) =>
      tx(`t-${i}`, { amountCents: -(10000 + i * 100) }))
    const manyReceipts = Array.from({ length: 500 }, (_, i) =>
      receipt(`r-${i}`, { total: 100 + i }))
    const pairs = selectUniqueReceiptAutoLinks(manyTxs, manyReceipts)
    expect(pairs).toHaveLength(500)
    expect(pairs[0]).toEqual({ receiptId: 'r-0', transactionId: 't-0' })
  })

  it('links zero when every candidate is mutually compatible', () => {
    const transactions = [tx('t1'), tx('t2', { amountCents: -6301, date: '2026-11-03' })]
    const receipts = [receipt('r1'), receipt('r2', { total: 63.01, date: '2026-11-03' })]
    expect(selectUniqueReceiptAutoLinks(transactions, receipts)).toEqual([])
  })

  it('selects each side of two disambiguated pairs, sorted by transactionId', () => {
    const transactions = [
      tx('t-b', { amountCents: -2000 }),
      tx('t-a', { amountCents: -1000 }),
    ]
    const receipts = [
      receipt('r-b', { total: 20 }),
      receipt('r-a', { total: 10 }),
    ]
    expect(selectUniqueReceiptAutoLinks(transactions, receipts)).toEqual([
      { receiptId: 'r-a', transactionId: 't-a' },
      { receiptId: 'r-b', transactionId: 't-b' },
    ])
  })
})

describe('matchReceiptTransactions (mocked persistence)', () => {
  const freshRow = (id: string, date = '2026-11-02') => ({ id, date: new Date(`${date}T12:00:00Z`) })
  const universeTxRow = (id: string, amount: string, date = '2026-11-02', currency = 'EUR') => ({
    id,
    amount,
    date: new Date(`${date}T12:00:00Z`),
    account: { currency },
  })
  const receiptRow = (id: string, total: unknown, date = '2026-11-02') => ({
    id,
    status: 'NEEDS_REVIEW' as ReceiptStatus,
    extractedData: { total, currency: 'EUR', date },
  })

  function mockLoads(fresh: ReturnType<typeof freshRow>[], universe: ReturnType<typeof universeTxRow>[]) {
    mocks.txFindMany.mockImplementation(async (args?: { select?: { account?: unknown } }) =>
      args?.select?.account ? universe : fresh)
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mocks.lockQuery.mockResolvedValue([{ id: 'locked' }])
    mocks.receiptCount.mockResolvedValue(0)
    mocks.receiptUpdateMany.mockResolvedValue({ count: 1 })
    mocks.transaction.mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) => callback({
      $queryRaw: mocks.lockQuery,
      receipt: { count: mocks.receiptCount, updateMany: mocks.receiptUpdateMany },
    }))
    mocks.receiptFindMany.mockResolvedValue([])
    mocks.txFindMany.mockResolvedValue([])
  })

  it('links a unique pair touching a newly imported transaction, from the full universe', async () => {
    mockLoads([freshRow('tx-new')], [universeTxRow('tx-new', '-63.00')])
    mocks.receiptFindMany.mockResolvedValue([receiptRow('r1', 63)])

    await matchReceiptTransactions('owner-1', ['tx-new'])

    // Universe loads see every unlinked eligible receipt / in-envelope tx,
    // not just the freshly imported transaction.
    expect(mocks.receiptFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        userId: 'owner-1',
        transactionId: null,
        status: { in: ['NEEDS_REVIEW', 'READY'] },
      }),
    }))
    expect(mocks.receiptCount).toHaveBeenCalledWith({ where: { transactionId: 'tx-new' } })
    expect(mocks.receiptUpdateMany).toHaveBeenCalledTimes(1)
    expect(mocks.receiptUpdateMany).toHaveBeenCalledWith({
      where: {
        id: 'r1',
        userId: 'owner-1',
        transactionId: null,
        status: { in: ['NEEDS_REVIEW', 'READY'] },
      },
      data: { transactionId: 'tx-new' },
    })
  })

  it('links zero when an existing debit also matches the new receipt pair', async () => {
    mockLoads(
      [freshRow('tx-new')],
      [universeTxRow('tx-existing', '-63.00'), universeTxRow('tx-new', '-63.00')],
    )
    mocks.receiptFindMany.mockResolvedValue([receiptRow('r1', 63)])

    await matchReceiptTransactions('owner-1', ['tx-new'])

    expect(mocks.transaction).not.toHaveBeenCalled()
    expect(mocks.receiptUpdateMany).not.toHaveBeenCalled()
  })

  it('regression: Jan 1 target + Jan 2 receipt + Jan 3 existing debit links zero (±2 tx envelope)', async () => {
    mockLoads(
      [freshRow('tx-target', '2026-01-01')],
      [universeTxRow('tx-target', '-63.00', '2026-01-01'), universeTxRow('tx-existing', '-63.00', '2026-01-03')],
    )
    mocks.receiptFindMany.mockResolvedValue([receiptRow('r1', 63, '2026-01-02')])

    await matchReceiptTransactions('owner-1', ['tx-target'])

    // The transaction universe must reach Jan 3 (target ±2 days), otherwise
    // the Jan 2 receipt looks uniquely matched to the Jan 1 target.
    const universeCall = mocks.txFindMany.mock.calls.find(call => call[0]?.select?.account)
    expect(universeCall?.[0].where.date).toEqual({
      gte: new Date('2025-12-30T00:00:00Z'),
      lt: new Date('2026-01-04T00:00:00Z'),
    })
    expect(mocks.receiptUpdateMany).not.toHaveBeenCalled()
  })

  it('retains the ±1 day transaction envelope for receipt targets', async () => {
    mocks.txFindMany.mockResolvedValue([universeTxRow('tx1', '-63.00', '2026-01-02')])
    mocks.receiptFindMany.mockResolvedValue([receiptRow('r1', 63, '2026-01-02')])

    await runUniqueReceiptAutoLinks('owner-1', {
      targetReceiptIds: ['r1'],
      rangeStart: '2026-01-02',
      rangeEnd: '2026-01-02',
    })

    expect(mocks.txFindMany.mock.calls[0][0].where.date).toEqual({
      gte: new Date('2026-01-01T00:00:00Z'),
      lt: new Date('2026-01-04T00:00:00Z'),
    })
  })

  it('does not write pairs that do not touch a target transaction', async () => {
    mockLoads(
      [freshRow('tx-new', '2026-11-05')],
      [universeTxRow('tx-existing', '-63.00'), universeTxRow('tx-new', '-10.00', '2026-11-05')],
    )
    mocks.receiptFindMany.mockResolvedValue([receiptRow('r1', 63)])

    await matchReceiptTransactions('owner-1', ['tx-new'])

    expect(mocks.receiptFindMany).toHaveBeenCalled()
    expect(mocks.transaction).not.toHaveBeenCalled()
    expect(mocks.receiptUpdateMany).not.toHaveBeenCalled()
  })

  it('lets a concurrent manual link win: existing receipt count skips the write', async () => {
    mockLoads([freshRow('tx-new')], [universeTxRow('tx-new', '-63.00')])
    mocks.receiptFindMany.mockResolvedValue([receiptRow('r1', 63)])
    mocks.receiptCount.mockResolvedValue(1)

    await matchReceiptTransactions('owner-1', ['tx-new'])

    expect(mocks.receiptUpdateMany).not.toHaveBeenCalled()
  })

  it('skips silently when the conditional update reports no row changed', async () => {
    mockLoads([freshRow('tx-new')], [universeTxRow('tx-new', '-63.00')])
    mocks.receiptFindMany.mockResolvedValue([receiptRow('r1', 63)])
    mocks.receiptUpdateMany.mockResolvedValue({ count: 0 })

    await expect(matchReceiptTransactions('owner-1', ['tx-new'])).resolves.toBeUndefined()
    expect(mocks.receiptUpdateMany).toHaveBeenCalledTimes(1)
  })

  it('applies multiple unique pairs sorted by transactionId inside locked transactions', async () => {
    mockLoads(
      [freshRow('tx-b'), freshRow('tx-a')],
      [universeTxRow('tx-b', '-20.00'), universeTxRow('tx-a', '-10.00')],
    )
    mocks.receiptFindMany.mockResolvedValue([receiptRow('r-b', 20), receiptRow('r-a', 10)])

    await matchReceiptTransactions('owner-1', ['tx-b', 'tx-a'])

    expect(mocks.receiptUpdateMany.mock.calls.map(call => call[0].data.transactionId))
      .toEqual(['tx-a', 'tx-b'])
  })

  it('returns without loading receipts when no fresh unlinked transaction exists', async () => {
    mockLoads([], [])

    await matchReceiptTransactions('owner-1', ['tx-gone'])

    expect(mocks.receiptFindMany).not.toHaveBeenCalled()
    expect(mocks.receiptUpdateMany).not.toHaveBeenCalled()
  })
})
