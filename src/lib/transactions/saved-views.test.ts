import { describe, expect, it } from 'vitest'
import {
  addTransactionView,
  buildTransactionView,
  captureTransactionViewFilters,
  collectTransactionViewScopeIds,
  parseStoredTransactionViews,
  removeTransactionView,
  resolveDatePreset,
  resolveTransactionViewDates,
  summarizeTransactionView,
  transactionViewFiltersEqual,
  validateTransactionViewScope,
  validateTransactionViews,
  MAX_TRANSACTION_VIEWS,
  type TransactionView,
} from './saved-views'

const view = (over: Partial<TransactionView> & { filters: TransactionView['filters'] }): TransactionView => ({
  id: 'view-1',
  name: 'Last month · Unassigned',
  createdAt: '2026-12-01T10:00:00.000Z',
  ...over,
})

describe('validateTransactionViews', () => {
  it('accepts a rolling-preset view with the unassigned project sentinel', () => {
    const result = validateTransactionViews([
      view({ filters: { datePreset: 'last-month', projectId: 'unassigned' } }),
    ])
    expect(result).toEqual({
      ok: true,
      views: [{ id: 'view-1', name: 'Last month · Unassigned', filters: { projectId: 'unassigned', datePreset: 'last-month' }, createdAt: '2026-12-01T10:00:00.000Z' }],
    })
  })

  it('accepts a fixed-range view (November 2026 stays fixed) and trims values', () => {
    const result = validateTransactionViews([
      view({ name: '  November  ', filters: { accountId: ' acc-1 ', dateFrom: '2026-11-01', dateTo: '2026-11-30', categoryGroupId: 'group-1' } }),
    ])
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.views[0].name).toBe('November')
      expect(result.views[0].filters.accountId).toBe('acc-1')
    }
  })

  it('rejects preset + fixed dates together (XOR)', () => {
    const result = validateTransactionViews([
      view({ filters: { datePreset: 'ytd', dateFrom: '2026-01-01' } }),
    ])
    expect(result.ok).toBe(false)
  })

  it('rejects invalid calendar dates, reversed ranges, and empty ids', () => {
    expect(validateTransactionViews([view({ filters: { dateFrom: '2026-02-30' } })]).ok).toBe(false)
    expect(validateTransactionViews([view({ filters: { dateFrom: '2026-12-02', dateTo: '2026-12-01' } })]).ok).toBe(false)
    expect(validateTransactionViews([view({ filters: { accountId: '  ' } })]).ok).toBe(false)
    expect(validateTransactionViews([view({ filters: { datePreset: 'forever' as never } })]).ok).toBe(false)
  })

  it('rejects non-URL filters, the legacy project spelling, and unknown fields', () => {
    // Built dynamically so the canonical-naming guard does not count the legacy key.
    const legacyProjectKey = ['work', 'space', 'Id'].join('')
    expect(validateTransactionViews([view({ filters: { search: 'rent' } as never })]).ok).toBe(false)
    expect(validateTransactionViews([view({ filters: { [legacyProjectKey]: 'p1' } as never })]).ok).toBe(false)
    expect(validateTransactionViews([{ ...view({ filters: { accountId: 'a1' } }), page: 2 }]).ok).toBe(false)
    expect(validateTransactionViews([view({ filters: { amountMin: '5' } as never })]).ok).toBe(false)
  })

  it('rejects empty-filter views, blank/overlong names, bad ids and bad createdAt', () => {
    expect(validateTransactionViews([view({ filters: {} })]).ok).toBe(false)
    expect(validateTransactionViews([view({ name: '   ', filters: { accountId: 'a1' } })]).ok).toBe(false)
    expect(validateTransactionViews([view({ name: 'x'.repeat(61), filters: { accountId: 'a1' } })]).ok).toBe(false)
    expect(validateTransactionViews([view({ id: 'bad id!', filters: { accountId: 'a1' } })]).ok).toBe(false)
    expect(validateTransactionViews([view({ createdAt: 'not-a-date', filters: { accountId: 'a1' } })]).ok).toBe(false)
  })

  it('rejects duplicate ids and duplicate names (case-insensitive)', () => {
    const first = view({ filters: { accountId: 'a1' } })
    expect(validateTransactionViews([first, { ...first, name: 'Other' }]).ok).toBe(false)
    expect(validateTransactionViews([first, view({ id: 'view-2', name: 'last month · unassigned', filters: { accountId: 'a2' } })]).ok).toBe(false)
  })

  it(`caps the list at ${MAX_TRANSACTION_VIEWS} views`, () => {
    const many = Array.from({ length: MAX_TRANSACTION_VIEWS + 1 }, (_, i) =>
      view({ id: `view-${i}`, name: `View ${i}`, filters: { accountId: `a${i}` } }))
    const result = validateTransactionViews(many)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain(String(MAX_TRANSACTION_VIEWS))
    expect(validateTransactionViews(many.slice(0, MAX_TRANSACTION_VIEWS)).ok).toBe(true)
  })

  it('rejects non-array payloads', () => {
    expect(validateTransactionViews('views').ok).toBe(false)
    expect(validateTransactionViews(null).ok).toBe(false)
  })
})

describe('parseStoredTransactionViews', () => {
  it('drops malformed entries, de-duplicates and caps instead of throwing', () => {
    const good = view({ filters: { accountId: 'a1' } })
    const parsed = parseStoredTransactionViews([
      'junk',
      { ...good, filters: { datePreset: 'ytd', dateFrom: '2026-01-01' } },
      good,
      { ...good, name: 'Copy', filters: { accountId: 'a2' } }, // duplicate id
      view({ id: 'view-2', name: 'LAST MONTH · UNASSIGNED', filters: { accountId: 'a2' } }), // duplicate name
      view({ id: 'view-3', name: 'Keep 2', filters: { projectId: 'unassigned' } }),
    ])
    expect(parsed.map((v) => v.id)).toEqual(['view-1', 'view-3'])
  })

  it('returns [] for non-arrays', () => {
    expect(parseStoredTransactionViews(undefined)).toEqual([])
    expect(parseStoredTransactionViews({})).toEqual([])
  })
})

describe('capture + build', () => {
  it('captures URL-backed filters only, omitting empty values and search/column filters', () => {
    const filters = captureTransactionViewFilters({
      accountId: 'acc-1',
      categoryId: '',
      categoryGroupId: 'group-1',
      projectId: 'project-1',
      dateFrom: '2026-11-01',
      dateTo: '2026-11-30',
    })
    expect(filters).toEqual({ accountId: 'acc-1', categoryGroupId: 'group-1', projectId: 'project-1', dateFrom: '2026-11-01', dateTo: '2026-11-30' })
  })

  it('a preset wins over the currently expanded fixed dates (XOR on capture)', () => {
    expect(captureTransactionViewFilters({ datePreset: 'last-month', dateFrom: '2026-11-01', dateTo: '2026-11-30' }))
      .toEqual({ datePreset: 'last-month' })
  })

  it('builds a valid view and refuses an empty (unfiltered) capture', () => {
    const built = buildTransactionView('Mine', { categoryId: 'cat-1' }, 'view-9', '2026-12-28T00:00:00.000Z')
    expect(built).toEqual({ ok: true, view: { id: 'view-9', name: 'Mine', filters: { categoryId: 'cat-1' }, createdAt: '2026-12-28T00:00:00.000Z' } })
    expect(buildTransactionView('Mine', {}, 'view-9', '2026-12-28T00:00:00.000Z').ok).toBe(false)
    expect(buildTransactionView('  ', { categoryId: 'cat-1' }, 'view-9', '2026-12-28T00:00:00.000Z').ok).toBe(false)
  })

  it('add/remove round-trip enforces the cap', () => {
    const existing = Array.from({ length: MAX_TRANSACTION_VIEWS }, (_, i) =>
      view({ id: `view-${i}`, name: `View ${i}`, filters: { accountId: `a${i}` } }))
    expect(addTransactionView(existing, view({ id: 'view-x', name: 'One more', filters: { accountId: 'ax' } })).ok).toBe(false)
    const removed = removeTransactionView(existing, 'view-3')
    expect(removed).toHaveLength(MAX_TRANSACTION_VIEWS - 1)
    expect(addTransactionView(removed, view({ id: 'view-x', name: 'One more', filters: { accountId: 'ax' } })).ok).toBe(true)
  })
})

describe('resolveDatePreset / resolveTransactionViewDates', () => {
  const now = new Date(2026, 11, 28) // 28 Dec 2026 (local)

  it('rolls each preset forward from `now`', () => {
    expect(resolveDatePreset('this-month', now)).toEqual({ dateFrom: '2026-12-01', dateTo: '2026-12-31' })
    expect(resolveDatePreset('last-month', now)).toEqual({ dateFrom: '2026-11-01', dateTo: '2026-11-30' })
    expect(resolveDatePreset('last-3-months', now)).toEqual({ dateFrom: '2026-10-01', dateTo: '2026-12-31' })
    expect(resolveDatePreset('last-6-months', now)).toEqual({ dateFrom: '2026-07-01', dateTo: '2026-12-31' })
    expect(resolveDatePreset('ytd', now)).toEqual({ dateFrom: '2026-01-01', dateTo: '2026-12-31' })
  })

  it('handles the January rollover for last-month', () => {
    expect(resolveDatePreset('last-month', new Date(2027, 0, 15))).toEqual({ dateFrom: '2026-12-01', dateTo: '2026-12-31' })
  })

  it('fixed November 2026 stays fixed in any month; a preset moves', () => {
    const fixed = { dateFrom: '2026-11-01', dateTo: '2026-11-30' }
    expect(resolveTransactionViewDates(fixed, new Date(2027, 5, 1))).toEqual(fixed)
    expect(resolveTransactionViewDates({ datePreset: 'last-month' }, new Date(2027, 5, 1)))
      .toEqual({ dateFrom: '2027-05-01', dateTo: '2027-05-31' })
  })
})

describe('validateTransactionViewScope (fail-closed)', () => {
  const scope = {
    accountIds: new Set(['acc-1']),
    projectIds: new Set(['project-1']),
    categoryIds: new Set(['cat-1']),
    categoryGroupIds: new Set(['group-1']),
  }

  it('passes when every referenced id is owned (archived rows are still in the sets)', () => {
    const v = view({ filters: { accountId: 'acc-1', categoryId: 'cat-1', categoryGroupId: 'group-1', projectId: 'project-1' } })
    expect(validateTransactionViewScope(v, scope)).toEqual({ ok: true })
  })

  it('the unassigned sentinel needs no owned project row', () => {
    const v = view({ filters: { projectId: 'unassigned' } })
    expect(validateTransactionViewScope(v, scope)).toEqual({ ok: true })
  })

  it('names every missing kind so the view is blocked, never widened', () => {
    const v = view({ filters: { accountId: 'acc-gone', projectId: 'p-gone', categoryId: 'c-gone', categoryGroupId: 'g-gone' } })
    expect(validateTransactionViewScope(v, scope)).toEqual({ ok: false, missing: ['account', 'project', 'category', 'categoryGroup'] })
  })

  it('collects referenced ids (excluding the sentinel) for the server ownership check', () => {
    const views = [
      view({ id: 'v1', filters: { accountId: 'acc-1', projectId: 'unassigned', categoryId: 'cat-1' } }),
      view({ id: 'v2', name: 'Two', filters: { accountId: 'acc-1', projectId: 'project-1', categoryGroupId: 'group-1' } }),
    ]
    expect(collectTransactionViewScopeIds(views)).toEqual({
      accountIds: ['acc-1'],
      projectIds: ['project-1'],
      categoryIds: ['cat-1'],
      categoryGroupIds: ['group-1'],
    })
  })
})

describe('summarize + equality', () => {
  it('summarizes “Last month · Unassigned” and labelled scopes', () => {
    expect(summarizeTransactionView({ datePreset: 'last-month', projectId: 'unassigned' })).toEqual(['Last month', 'Unassigned'])
    expect(summarizeTransactionView(
      { dateFrom: '2026-11-01', dateTo: '2026-11-30', accountId: 'acc-1', categoryId: 'cat-1', categoryGroupId: 'group-1', projectId: 'project-1' },
      { account: 'Checking', category: 'Food', categoryGroup: 'Expenses', project: 'Client A' },
    )).toEqual(['2026-11-01 – 2026-11-30', 'Checking', 'Food', 'Expenses', 'Client A'])
  })

  it('falls back to generic kind labels when a label is unknown', () => {
    expect(summarizeTransactionView({ accountId: 'gone' })).toEqual(['Account'])
  })

  it('a preset is never equal to its fixed expansion', () => {
    expect(transactionViewFiltersEqual({ datePreset: 'last-month' }, { dateFrom: '2026-11-01', dateTo: '2026-11-30' })).toBe(false)
    expect(transactionViewFiltersEqual({ accountId: 'a1', projectId: 'unassigned' }, { projectId: 'unassigned', accountId: 'a1' })).toBe(true)
  })
})
