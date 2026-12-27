import { describe, expect, it, vi } from 'vitest'
import {
  buildTransactionWhere,
  hasLineLevelFilter,
  loadTotalsByCurrency,
  parseCalendarDateRange,
  sumTotalsByCurrency,
  type TransactionFilters,
} from './query'

const USER = 'user-1'
const whereOf = (filters: TransactionFilters) => {
  const result = buildTransactionWhere(USER, filters)
  if (!result.ok) throw new Error(result.error)
  return result.where
}

describe('parseCalendarDateRange', () => {
  it('treats absent bounds as unbounded', () => {
    expect(parseCalendarDateRange()).toEqual({ ok: true })
    expect(parseCalendarDateRange(null, undefined)).toEqual({ ok: true })
    expect(parseCalendarDateRange(undefined, undefined)).toEqual({ ok: true })
  })

  it('produces UTC half-open bounds for a month range', () => {
    expect(parseCalendarDateRange('2026-01-01', '2026-01-31')).toEqual({
      ok: true,
      range: { gte: new Date('2026-01-01T00:00:00.000Z'), lt: new Date('2026-02-01T00:00:00.000Z') },
    })
  })

  it('supports either bound alone and year rollover', () => {
    expect(parseCalendarDateRange('2026-03-01')).toEqual({
      ok: true,
      range: { gte: new Date('2026-03-01T00:00:00.000Z') },
    })
    expect(parseCalendarDateRange(undefined, '2026-12-31')).toEqual({
      ok: true,
      range: { lt: new Date('2027-01-01T00:00:00.000Z') },
    })
  })

  it('allows a single-day range', () => {
    expect(parseCalendarDateRange('2026-05-05', '2026-05-05')).toEqual({
      ok: true,
      range: { gte: new Date('2026-05-05T00:00:00.000Z'), lt: new Date('2026-05-06T00:00:00.000Z') },
    })
  })

  it.each(['garbage', '2026-02-30', '2026-13-01', '2026-00-10', '01/02/2026', '2026-1-1', '2026-01-01Z', ''])(
    'rejects invalid dateFrom %j instead of broadening',
    (value) => {
      const result = parseCalendarDateRange(value)
      expect(result.ok).toBe(false)
    },
  )

  it.each(['garbage', '2026-02-29', '2026-04-31', ''])('rejects invalid dateTo %j', (value) => {
    expect(parseCalendarDateRange(undefined, value).ok).toBe(false)
  })

  it('accepts the 2028 leap day', () => {
    expect(parseCalendarDateRange('2028-02-29', '2028-02-29').ok).toBe(true)
  })

  it('rejects dateFrom after dateTo', () => {
    const result = parseCalendarDateRange('2026-02-01', '2026-01-31')
    expect(result).toEqual({ ok: false, error: expect.stringContaining('dateFrom') })
  })
})

describe('buildTransactionWhere', () => {
  it('scopes the base query to the caller only', () => {
    expect(whereOf({})).toEqual({ account: { userId: USER } })
  })

  it('filters by account id and legacy account name together', () => {
    expect(whereOf({ accountId: 'acct-1' })).toMatchObject({ account: { userId: USER }, accountId: 'acct-1' })
    expect(whereOf({ accountName: 'Checking' })).toMatchObject({ account: { userId: USER, name: 'Checking' } })
    expect(whereOf({ accountId: 'acct-1', accountName: 'Checking' })).toMatchObject({
      account: { userId: USER, name: 'Checking' }, accountId: 'acct-1',
    })
  })

  it('applies the shared UTC date range', () => {
    expect(whereOf({ dateFrom: '2026-01-01', dateTo: '2026-01-31' }).date).toEqual({
      gte: new Date('2026-01-01T00:00:00.000Z'),
      lt: new Date('2026-02-01T00:00:00.000Z'),
    })
  })

  it('owner-scopes the project filter including splits and unassigned', () => {
    expect(whereOf({ projectId: 'proj-foreign' })).toMatchObject({
      AND: [{ OR: [
        { projectId: 'proj-foreign', project: { is: { id: 'proj-foreign', userId: USER } }, splits: { none: {} } },
        { splits: { some: { projectId: 'proj-foreign', project: { is: { id: 'proj-foreign', userId: USER } } } } },
      ] }],
    })
    const unassigned = whereOf({ projectId: 'unassigned' })
    expect(JSON.stringify(unassigned)).toContain('"userId":"user-1"')
    expect(JSON.stringify(unassigned)).toContain('UNATTRIBUTED')
  })

  it('owner-scopes category and category-group relations so foreign ids match nothing', () => {
    expect(whereOf({ categoryId: 'cat-foreign' })).toMatchObject({
      categoryId: 'cat-foreign',
      categoryRef: { is: { userId: USER, id: 'cat-foreign' } },
    })
    expect(whereOf({ categoryGroupId: 'grp-foreign' })).toMatchObject({
      categoryRef: { is: { userId: USER, groupId: 'grp-foreign' } },
    })
    // Both together stay a single intersection clause.
    expect(whereOf({ categoryId: 'cat-1', categoryGroupId: 'grp-1' })).toMatchObject({
      categoryId: 'cat-1',
      categoryRef: { is: { userId: USER, id: 'cat-1', groupId: 'grp-1' } },
    })
  })

  it('keeps parent-basis categoryId semantics (split lines deferred to R1a)', () => {
    const where = whereOf({ categoryId: 'cat-1' })
    expect(JSON.stringify(where)).not.toContain('splits')
  })

  it('owner-scopes payee and global-search relation branches', () => {
    expect(whereOf({ payeeName: 'Coffee' })).toMatchObject({
      payee: { is: { userId: USER, name: { contains: 'Coffee', mode: 'insensitive' } } },
    })
    const searched = whereOf({ search: 'Victim Secret' })
    expect(searched).toMatchObject({
      AND: [{ OR: expect.arrayContaining([
        { payee: { is: { userId: USER, name: { contains: 'Victim Secret', mode: 'insensitive' } } } },
        { categoryRef: { is: { userId: USER, name: { contains: 'Victim Secret', mode: 'insensitive' } } } },
        { project: { is: { userId: USER, name: { contains: 'Victim Secret', mode: 'insensitive' } } } },
      ]) }],
    })
    expect(JSON.stringify(searched)).not.toContain('"project":{"is":{"name"')
  })

  it('applies text and amount filters', () => {
    expect(whereOf({
      description: 'Coffee', notes: 'oat', amountMin: -20, amountMax: -1,
    })).toMatchObject({
      description: { contains: 'Coffee', mode: 'insensitive' },
      notes: { contains: 'oat', mode: 'insensitive' },
      amount: { gte: -20, lte: -1 },
    })
    expect(whereOf({ amountMin: 0 })).toMatchObject({ amount: { gte: 0 } })
    expect(whereOf({ amountMax: 5 })).toMatchObject({ amount: { lte: 5 } })
  })

  it.each([
    [{ accountId: '' }, 'Choose a single account filter.'],
    [{ accountId: '  ' }, 'Choose a single account filter.'],
    [{ accountName: '' }, 'Choose a single account filter.'],
    [{ projectId: '' }, 'Invalid project filter.'],
    [{ categoryId: ' ' }, 'Invalid category filter.'],
    [{ categoryGroupId: '' }, 'Invalid category group filter.'],
    [{ search: '' }, 'Invalid search filter.'],
    [{ description: '' }, 'Invalid description filter.'],
    [{ notes: '' }, 'Invalid notes filter.'],
    [{ payeeName: '' }, 'Invalid payeeName filter.'],
  ] as const)('fails closed on empty filter %j', (filters, message) => {
    expect(buildTransactionWhere(USER, filters)).toEqual({ ok: false, error: message })
  })

  it('fails closed on an empty user id', () => {
    expect(buildTransactionWhere('', {})).toEqual({ ok: false, error: 'Invalid transaction filter.' })
    expect(buildTransactionWhere('   ', {})).toEqual({ ok: false, error: 'Invalid transaction filter.' })
  })

  it.each([
    { amountMin: Number.NaN },
    { amountMax: Number.POSITIVE_INFINITY },
    { amountMin: 10, amountMax: 5 },
    { dateFrom: 'garbage' },
    { dateTo: '2026-02-30' },
    { dateFrom: '2026-02-01', dateTo: '2026-01-01' },
  ])('fails closed on malformed filter %j', (filters) => {
    expect(buildTransactionWhere(USER, filters).ok).toBe(false)
  })

  it('allows equal amount bounds', () => {
    expect(buildTransactionWhere(USER, { amountMin: 5, amountMax: 5 }).ok).toBe(true)
  })

  it('states the amount-range rule as less-than-or-equal', () => {
    expect(buildTransactionWhere(USER, { amountMin: 10, amountMax: 5 })).toEqual({
      ok: false,
      error: 'Invalid amount range: amountMin must be less than or equal to amountMax.',
    })
  })

  it('parses money-looking searches via the shared amount parser, not parseFloat', () => {
    const orOf = (search: string) => {
      const where = whereOf({ search })
      const clause = (where.AND as Array<{ OR: unknown[] }>)[0]
      return clause.OR as Array<Record<string, unknown>>
    }
    // European decimal comma and currency symbols are money, not text prefixes.
    expect(orOf('12,50')).toContainEqual({ amount: 12.5 })
    expect(orOf('12,50')).toContainEqual({ amount: -12.5 })
    expect(orOf('€12.50')).toContainEqual({ amount: 12.5 })
    // A numeric prefix alone is not an amount: no amount branches are added.
    expect(orOf('12abc').some(branch => 'amount' in branch)).toBe(false)
    expect(orOf('Coffee').some(branch => 'amount' in branch)).toBe(false)
  })
})

describe('hasLineLevelFilter', () => {
  it.each([
    [{}, false],
    [{ accountId: 'a' }, false],
    [{ dateFrom: '2026-01-01', search: 'x', amountMin: 1 }, false],
    [{ projectId: 'p' }, true],
    [{ projectId: 'unassigned' }, true],
    [{ categoryId: 'c' }, true],
    [{ categoryGroupId: 'g' }, true],
  ] as const)('classifies %j as line-level=%s', (filters, expected) => {
    expect(hasLineLevelFilter(filters)).toBe(expected)
  })
})

describe('sumTotalsByCurrency', () => {
  const accounts = [
    { id: 'acct-eur-1', currency: 'EUR' },
    { id: 'acct-eur-2', currency: 'eur' },
    { id: 'acct-usd', currency: 'USD' },
    { id: 'acct-blank', currency: '  ' },
  ]

  it('sums signed amounts and counts per normalized currency, sorted by currency', () => {
    expect(sumTotalsByCurrency([
      { accountId: 'acct-eur-1', amount: '100.00', count: 2 },
      { accountId: 'acct-eur-2', amount: '-40.50', count: 1 },
      { accountId: 'acct-usd', amount: '-12.25', count: 3 },
    ], accounts)).toEqual([
      { currency: 'EUR', netActivity: '59.50', entryCount: 3 },
      { currency: 'USD', netActivity: '-12.25', entryCount: 3 },
    ])
  })

  it('counts a split parent once at its parent amount (group-by basis)', () => {
    // One grouped row per transaction/account: a 70/30 split is a single
    // parent row of -100, so it contributes exactly -100 once.
    expect(sumTotalsByCurrency([
      { accountId: 'acct-eur-1', amount: '-100.00', count: 1 },
    ], accounts)).toEqual([{ currency: 'EUR', netActivity: '-100.00', entryCount: 1 }])
  })

  it('skips rows without an owner-scoped account or usable currency', () => {
    expect(sumTotalsByCurrency([
      { accountId: 'acct-foreign', amount: '999.00', count: 9 },
      { accountId: 'acct-blank', amount: '5.00', count: 1 },
      { accountId: 'acct-usd', amount: null, count: 1 },
    ], accounts)).toEqual([{ currency: 'USD', netActivity: '0.00', entryCount: 1 }])
  })

  it('returns an empty list for no rows', () => {
    expect(sumTotalsByCurrency([], accounts)).toEqual([])
  })
})

describe('loadTotalsByCurrency', () => {
  it('groups the entire filtered set and maps currencies owner-scoped', async () => {
    const groupBy = vi.fn(async () => [
      { accountId: 'acct-1', _sum: { amount: '150.00' }, _count: { _all: 3 } },
      { accountId: 'acct-2', _sum: { amount: '-50.00' }, _count: { _all: 1 } },
    ])
    const findMany = vi.fn(async () => [
      { id: 'acct-1', currency: 'EUR' },
      { id: 'acct-2', currency: 'USD' },
    ])
    const db = { transaction: { groupBy }, account: { findMany } }
    const where = { account: { userId: USER }, accountId: 'acct-1' }
    await expect(loadTotalsByCurrency(db as never, USER, where)).resolves.toEqual([
      { currency: 'EUR', netActivity: '150.00', entryCount: 3 },
      { currency: 'USD', netActivity: '-50.00', entryCount: 1 },
    ])
    expect(groupBy).toHaveBeenCalledWith({
      by: ['accountId'], where, _sum: { amount: true }, _count: { _all: true },
    })
    expect(findMany).toHaveBeenCalledWith({
      where: { userId: USER, id: { in: ['acct-1', 'acct-2'] } },
      select: { id: true, currency: true },
    })
  })

  it('returns [] without an account lookup when no rows match', async () => {
    const groupBy = vi.fn(async () => [])
    const findMany = vi.fn(async () => [])
    const db = { transaction: { groupBy }, account: { findMany } }
    await expect(loadTotalsByCurrency(db as never, USER, {})).resolves.toEqual([])
    expect(findMany).not.toHaveBeenCalled()
  })
})
