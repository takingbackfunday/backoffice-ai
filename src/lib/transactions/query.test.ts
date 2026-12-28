import { describe, expect, it, vi } from 'vitest'
import {
  buildTransactionWhere,
  buildTransactionWhereParts,
  computeMatchedSplitAmount,
  hasLineLevelFilter,
  loadLineTotalsByCurrency,
  loadTotalsByCurrency,
  parseCalendarDateRange,
  sumTotalsByCurrency,
  type MatchableSplit,
  type TransactionFilters,
} from './query'
import {
  buildLineScopeWhere,
  buildParentLinePredicate,
  buildSplitLinePredicate,
  transactionProjectScope,
} from '../transaction-project-scope'

const USER = 'user-1'
const whereOf = (filters: TransactionFilters) => {
  const result = buildTransactionWhere(USER, filters)
  if (!result.ok) throw new Error(result.error)
  return result.where
}
const partsOf = (filters: TransactionFilters) => {
  const result = buildTransactionWhereParts(USER, filters)
  if (!result.ok) throw new Error(result.error)
  return result.parts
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
        { splits: { some: { userId: USER, projectId: 'proj-foreign', project: { is: { id: 'proj-foreign', userId: USER } } } } },
      ] }],
    })
    const unassigned = whereOf({ projectId: 'unassigned' })
    expect(JSON.stringify(unassigned)).toContain('"userId":"user-1"')
    expect(JSON.stringify(unassigned)).toContain('UNATTRIBUTED')
  })

  it('owner-scopes category and category-group relations so foreign ids match nothing (same-line clause)', () => {
    expect(whereOf({ categoryId: 'cat-foreign' })).toMatchObject({
      AND: [{ OR: [
        { splits: { none: {} }, categoryId: 'cat-foreign', categoryRef: { is: { userId: USER, id: 'cat-foreign' } } },
        { splits: { some: { userId: USER, categoryId: 'cat-foreign', category: { is: { userId: USER, id: 'cat-foreign' } } } } },
      ] }],
    })
    expect(whereOf({ categoryGroupId: 'grp-foreign' })).toMatchObject({
      AND: [{ OR: [
        { splits: { none: {} }, categoryRef: { is: { userId: USER, groupId: 'grp-foreign' } } },
        { splits: { some: { userId: USER, category: { is: { userId: USER, groupId: 'grp-foreign' } } } } },
      ] }],
    })
    // Both together stay a single intersection on the SAME category/line.
    expect(whereOf({ categoryId: 'cat-1', categoryGroupId: 'grp-1' })).toMatchObject({
      AND: [{ OR: [
        { splits: { none: {} }, categoryId: 'cat-1', categoryRef: { is: { userId: USER, id: 'cat-1', groupId: 'grp-1' } } },
        { splits: { some: { userId: USER, categoryId: 'cat-1', category: { is: { userId: USER, id: 'cat-1', groupId: 'grp-1' } } } } },
      ] }],
    })
  })

  it('matches split lines for categoryId (R1a) instead of the cleared parent', () => {
    const where = whereOf({ categoryId: 'cat-1' })
    expect(where).not.toHaveProperty('categoryId')
    expect(where).not.toHaveProperty('categoryRef')
    expect(JSON.stringify(where)).toContain('"some"')
    expect(JSON.stringify(where)).toContain('"category"')
  })

  it('requires category, group and project on ONE line (cross-line trap)', () => {
    const where = whereOf({ categoryId: 'cat-1', categoryGroupId: 'grp-1', projectId: 'proj-1' })
    expect(where).toMatchObject({
      AND: [{ OR: [
        {
          splits: { none: {} },
          projectId: 'proj-1',
          project: { is: { id: 'proj-1', userId: USER } },
          categoryId: 'cat-1',
          categoryRef: { is: { userId: USER, id: 'cat-1', groupId: 'grp-1' } },
        },
        {
          splits: { some: {
            userId: USER,
            projectId: 'proj-1',
            project: { is: { id: 'proj-1', userId: USER } },
            categoryId: 'cat-1',
            category: { is: { userId: USER, id: 'cat-1', groupId: 'grp-1' } },
          } },
        },
      ] }],
    })
    // The stale parent fields of a split row are never consulted: the
    // unsplit branch is gated on `splits.none` and the split branch only
    // carries `userId` + split-line predicates.
    const clause = (where.AND as Array<{ OR: Array<Record<string, unknown>> }>)[0]
    expect(Object.keys(clause.OR[1])).toEqual(['splits'])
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

describe('buildTransactionWhereParts', () => {
  it('returns identical base/full where and null linePredicates without a line filter', () => {
    const parts = partsOf({ dateFrom: '2026-01-01' })
    expect(parts.linePredicates).toBeNull()
    expect(parts.baseWhere).toEqual(parts.fullWhere)
    expect(buildTransactionWhere(USER, { dateFrom: '2026-01-01' })).toEqual({ ok: true, where: parts.fullWhere })
  })

  it('keeps transaction-level filters (incl. parent amount bounds, B1) in baseWhere only', () => {
    const parts = partsOf({
      categoryId: 'cat-1', projectId: 'proj-1', amountMax: -90, dateFrom: '2026-01-01', description: 'Coffee',
    })
    expect(parts.linePredicates).toEqual({ projectId: 'proj-1', categoryId: 'cat-1' })
    expect(parts.baseWhere).toMatchObject({
      account: { userId: USER },
      date: { gte: new Date('2026-01-01T00:00:00.000Z') },
      description: { contains: 'Coffee', mode: 'insensitive' },
      amount: { lte: -90 },
    })
    expect(parts.baseWhere).not.toHaveProperty('categoryId')
    expect(parts.baseWhere).not.toHaveProperty('categoryRef')
    expect(parts.baseWhere).not.toHaveProperty('projectId')
    expect(parts.fullWhere).toMatchObject({
      AND: [{ OR: expect.arrayContaining([
        expect.objectContaining({ splits: { some: expect.objectContaining({ categoryId: 'cat-1' }) } }),
      ]) }],
    })
  })

  it('layers the same-line clause after the parent-level search clause', () => {
    const parts = partsOf({ categoryId: 'cat-1', search: 'Coffee' })
    const baseAnd = parts.baseWhere.AND as Array<Record<string, unknown>>
    const fullAnd = parts.fullWhere.AND as Array<Record<string, unknown>>
    expect(baseAnd).toHaveLength(1)
    expect(fullAnd).toHaveLength(2)
    expect(fullAnd[0]).toEqual(baseAnd[0])
    expect(JSON.stringify(fullAnd[1])).toContain('"splits"')
  })

  it('fails closed exactly like buildTransactionWhere', () => {
    expect(buildTransactionWhereParts(USER, { categoryId: '' })).toEqual({ ok: false, error: 'Invalid category filter.' })
    expect(buildTransactionWhereParts('', {})).toEqual({ ok: false, error: 'Invalid transaction filter.' })
  })
})

describe('transaction-project-scope line predicates', () => {
  it('builds parent and split predicates with the same owner-scoped rules', () => {
    const predicates = { projectId: 'proj-1', categoryId: 'cat-1', categoryGroupId: 'grp-1' }
    expect(buildParentLinePredicate(USER, predicates)).toEqual({
      projectId: 'proj-1',
      project: { is: { id: 'proj-1', userId: USER } },
      categoryId: 'cat-1',
      categoryRef: { is: { userId: USER, id: 'cat-1', groupId: 'grp-1' } },
    })
    expect(buildSplitLinePredicate(USER, predicates)).toEqual({
      userId: USER,
      projectId: 'proj-1',
      project: { is: { id: 'proj-1', userId: USER } },
      categoryId: 'cat-1',
      category: { is: { userId: USER, id: 'cat-1', groupId: 'grp-1' } },
    })
  })

  it('keeps the unassigned sentinel owner-scoped on both line shapes', () => {
    const unassigned = { OR: [{ projectId: null }, { project: { is: { userId: USER, accountingRole: 'UNATTRIBUTED' } } }] }
    expect(buildParentLinePredicate(USER, { projectId: 'unassigned' })).toEqual(unassigned)
    expect(buildSplitLinePredicate(USER, { projectId: 'unassigned' })).toEqual({ userId: USER, ...unassigned })
  })

  it('preserves transactionProjectScope as the project-only same-line clause', () => {
    expect(transactionProjectScope(USER, 'proj-1')).toEqual(buildLineScopeWhere(USER, { projectId: 'proj-1' }))
    expect(transactionProjectScope(USER, 'unassigned')).toEqual(buildLineScopeWhere(USER, { projectId: 'unassigned' }))
  })
})

describe('computeMatchedSplitAmount', () => {
  const split = (overrides: Partial<MatchableSplit> = {}): MatchableSplit => ({
    amount: '-30.00',
    userId: USER,
    categoryId: 'cat-1',
    projectId: 'proj-1',
    project: { id: 'proj-1', userId: USER, accountingRole: 'STANDARD' },
    category: { id: 'cat-1', userId: USER, groupId: 'grp-1' },
    ...overrides,
  })
  const otherLine = split({
    amount: '-70.00', categoryId: 'cat-2', projectId: 'proj-2',
    project: { id: 'proj-2', userId: USER, accountingRole: 'STANDARD' },
    category: { id: 'cat-2', userId: USER, groupId: 'grp-2' },
  })

  it('sums only the matching line portions (PRD €30 check)', () => {
    expect(computeMatchedSplitAmount(USER, [split(), otherLine], { categoryId: 'cat-1', projectId: 'proj-1' })).toBe('-30.00')
  })

  it('returns undefined for an unsplit row and "0.00" when no line matches', () => {
    expect(computeMatchedSplitAmount(USER, [], { categoryId: 'cat-1' })).toBeUndefined()
    expect(computeMatchedSplitAmount(USER, [otherLine], { categoryId: 'cat-1' })).toBe('0.00')
  })

  it('does not combine category and project across different lines', () => {
    const crossed = [
      split({ amount: '-20.00', projectId: 'proj-2', project: { id: 'proj-2', userId: USER, accountingRole: 'STANDARD' } }),
      split({
        amount: '-30.00', categoryId: 'cat-2', category: { id: 'cat-2', userId: USER, groupId: 'grp-2' },
      }),
    ]
    expect(computeMatchedSplitAmount(USER, crossed, { categoryId: 'cat-1', projectId: 'proj-1' })).toBe('0.00')
  })

  it('excludes foreign splits, projects and categories', () => {
    const foreignSplit = split({ userId: 'other-user' })
    const foreignProject = split({ project: { id: 'proj-1', userId: 'other-user', accountingRole: 'STANDARD' } })
    const foreignCategory = split({ category: { id: 'cat-1', userId: 'other-user', groupId: 'grp-1' } })
    expect(computeMatchedSplitAmount(USER, [foreignSplit, foreignProject, foreignCategory], { categoryId: 'cat-1', projectId: 'proj-1' })).toBe('0.00')
  })

  it('requires the group to belong to the same category', () => {
    expect(computeMatchedSplitAmount(USER, [split()], { categoryId: 'cat-1', categoryGroupId: 'grp-2' })).toBe('0.00')
    expect(computeMatchedSplitAmount(USER, [split()], { categoryGroupId: 'grp-1' })).toBe('-30.00')
  })

  it('applies the unassigned sentinel per line, owner-scoped', () => {
    const nullProject = split({ amount: '-15.00', projectId: null, project: null })
    const ownedUnattributed = split({
      amount: '-15.00', projectId: 'proj-un',
      project: { id: 'proj-un', userId: USER, accountingRole: 'UNATTRIBUTED' },
    })
    const foreignUnattributed = split({
      amount: '-99.00', projectId: 'proj-un-foreign',
      project: { id: 'proj-un-foreign', userId: 'other-user', accountingRole: 'UNATTRIBUTED' },
    })
    expect(computeMatchedSplitAmount(
      USER,
      [nullProject, ownedUnattributed, foreignUnattributed, split({ amount: '-5.00' })],
      { projectId: 'unassigned', categoryId: 'cat-1' },
    )).toBe('-30.00')
  })

  it('falls back to the scalar categoryId only when no category relation was loaded', () => {
    const bare = split()
    delete bare.category
    expect(computeMatchedSplitAmount(USER, [bare], { categoryId: 'cat-1' })).toBe('-30.00')
    expect(computeMatchedSplitAmount(USER, [bare], { categoryGroupId: 'grp-1' })).toBe('0.00')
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

describe('loadLineTotalsByCurrency', () => {
  const aggregateFor = (eurAmount: string, gbpAmount: string) => vi.fn(async ({ where }: {
    where: { transaction: { AND: Array<{ accountId?: { in: string[] } }> } }
  }) => {
    const ids = where.transaction.AND[1].accountId?.in ?? []
    const isGbp = ids.includes('acct-gbp')
    return {
      _sum: { amount: isGbp ? gbpAmount : eurAmount },
      _count: { _all: 1 },
    }
  })

  it('merges unsplit and split branches per normalized currency with entry and line counts', async () => {
    const parts = partsOf({ categoryId: 'cat-1', amountMax: -90, dateFrom: '2026-01-01' })
    const groupBy = vi.fn()
      .mockResolvedValueOnce([
        { accountId: 'acct-eur-1', _count: { _all: 2 } },
        { accountId: 'acct-gbp', _count: { _all: 1 } },
      ])
      .mockResolvedValueOnce([
        { accountId: 'acct-eur-1', _sum: { amount: '-100.00' }, _count: { _all: 1 } },
      ])
    const findMany = vi.fn(async () => [
      { id: 'acct-eur-1', currency: 'EUR' },
      { id: 'acct-gbp', currency: 'gbp' },
    ])
    const aggregate = aggregateFor('-30.00', '-40.00')
    const db = { transaction: { groupBy }, transactionSplit: { aggregate }, account: { findMany } }

    await expect(loadLineTotalsByCurrency(db as never, USER, parts)).resolves.toEqual([
      { currency: 'EUR', netActivity: '-130.00', entryCount: 2, lineCount: 2 },
      { currency: 'GBP', netActivity: '-40.00', entryCount: 1, lineCount: 1 },
    ])

    expect(groupBy).toHaveBeenCalledTimes(2)
    expect(groupBy.mock.calls[0][0]).toEqual({
      by: ['accountId'], where: parts.fullWhere, _count: { _all: true },
    })
    expect(groupBy.mock.calls[1][0]).toEqual({
      by: ['accountId'],
      where: { AND: [parts.baseWhere, { splits: { none: {} } }, buildParentLinePredicate(USER, { categoryId: 'cat-1' })] },
      _sum: { amount: true },
      _count: { _all: true },
    })
    expect(findMany).toHaveBeenCalledWith({
      where: { userId: USER, id: { in: ['acct-eur-1', 'acct-gbp'] } },
      select: { id: true, currency: true },
    })
    expect(aggregate).toHaveBeenCalledTimes(2)
    expect(aggregate.mock.calls.map(([args]) => args.where)).toEqual([
      expect.objectContaining({
        userId: USER,
        categoryId: 'cat-1',
        category: { is: { userId: USER, id: 'cat-1' } },
        transaction: { AND: [parts.baseWhere, { accountId: { in: ['acct-eur-1'] } }] },
      }),
      expect.objectContaining({
        transaction: { AND: [parts.baseWhere, { accountId: { in: ['acct-gbp'] } }] },
      }),
    ])
  })

  it('returns [] without account or aggregate lookups when nothing matches', async () => {
    const groupBy = vi.fn(async () => [])
    const findMany = vi.fn(async () => [])
    const aggregate = vi.fn(async () => ({ _sum: { amount: null }, _count: { _all: 0 } }))
    const db = { transaction: { groupBy }, transactionSplit: { aggregate }, account: { findMany } }
    await expect(loadLineTotalsByCurrency(db as never, USER, partsOf({ categoryId: 'cat-1' }))).resolves.toEqual([])
    expect(findMany).not.toHaveBeenCalled()
    expect(aggregate).not.toHaveBeenCalled()
  })

  it('returns undefined (never a partial sum) when an account is missing or blank', async () => {
    const parts = partsOf({ categoryId: 'cat-1' })
    const missingGroupBy = vi.fn(async () => [{ accountId: 'acct-missing', _count: { _all: 1 } }])
    const missingAggregate = vi.fn(async () => ({ _sum: { amount: null }, _count: { _all: 0 } }))
    const missingDb = {
      transaction: { groupBy: missingGroupBy },
      transactionSplit: { aggregate: missingAggregate },
      account: { findMany: vi.fn(async () => []) },
    }
    await expect(loadLineTotalsByCurrency(missingDb as never, USER, parts)).resolves.toBeUndefined()
    expect(missingAggregate).not.toHaveBeenCalled()

    const blankDb = {
      transaction: { groupBy: vi.fn(async () => [{ accountId: 'acct-1', _count: { _all: 1 } }]) },
      transactionSplit: { aggregate: missingAggregate },
      account: { findMany: vi.fn(async () => [{ id: 'acct-1', currency: '  ' }]) },
    }
    await expect(loadLineTotalsByCurrency(blankDb as never, USER, parts)).resolves.toBeUndefined()
  })

  it('returns undefined when an unsplit row resolves to an unowned account', async () => {
    const groupBy = vi.fn()
      .mockResolvedValueOnce([{ accountId: 'acct-1', _count: { _all: 1 } }])
      .mockResolvedValueOnce([{ accountId: 'acct-other', _sum: { amount: '-5.00' }, _count: { _all: 1 } }])
    const aggregate = vi.fn(async () => ({ _sum: { amount: null }, _count: { _all: 0 } }))
    const db = {
      transaction: { groupBy },
      transactionSplit: { aggregate },
      account: { findMany: vi.fn(async () => [{ id: 'acct-1', currency: 'EUR' }]) },
    }
    await expect(loadLineTotalsByCurrency(db as never, USER, partsOf({ categoryId: 'cat-1' }))).resolves.toBeUndefined()
    expect(aggregate).not.toHaveBeenCalled()
  })

  it('chunks split aggregates at 500 account ids per currency', async () => {
    const ids = Array.from({ length: 501 }, (_, i) => `acct-${i}`)
    const groupBy = vi.fn()
      .mockResolvedValueOnce(ids.map((accountId) => ({ accountId, _count: { _all: 1 } })))
      .mockResolvedValueOnce([])
    const aggregate = vi.fn(async () => ({ _sum: { amount: null }, _count: { _all: 0 } }))
    const db = {
      transaction: { groupBy },
      transactionSplit: { aggregate },
      account: { findMany: vi.fn(async () => ids.map((id) => ({ id, currency: 'EUR' }))) },
    }
    await expect(loadLineTotalsByCurrency(db as never, USER, partsOf({ categoryId: 'cat-1' }))).resolves.toEqual([
      { currency: 'EUR', netActivity: '0.00', entryCount: 501, lineCount: 0 },
    ])
    expect(aggregate).toHaveBeenCalledTimes(2)
    const calls = aggregate.mock.calls as unknown as Array<Array<{
      where: { transaction: { AND: Array<{ accountId?: { in: string[] } }> } }
    }>>
    expect(calls[0]?.[0]?.where.transaction.AND[1]?.accountId?.in).toHaveLength(500)
    expect(calls[1]?.[0]?.where.transaction.AND[1]?.accountId?.in).toHaveLength(1)
  })
})
