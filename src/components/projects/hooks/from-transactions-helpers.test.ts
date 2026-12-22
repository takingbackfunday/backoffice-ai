import { describe, it, expect } from 'vitest'
import {
  normalizeTx,
  txToLineItem,
  displayAmountString,
  matchingSplit,
  formatTxDate,
  checkCurrencies,
  projectBadgeLabel,
  toggleCachedSelection,
  addAllToCache,
  removeAllFromCache,
  cacheToList,
  type TxForPicker,
} from './from-transactions-helpers'

function rawTx(overrides: Record<string, unknown> = {}) {
  return {
    id: 'tx1',
    date: '2026-01-05T00:00:00.000Z',
    amount: -1234.56,
    description: 'Adobe',
    notes: 'design tools',
    category: 'Software',
    categoryId: 'cat1',
    project: { id: 'p1', name: 'Acme Corp' },
    categoryRef: { name: 'Software', group: { name: 'Expenses' } },
    payee: { name: 'Adobe Inc' },
    account: { id: 'acc1', name: 'Checking', currency: 'EUR' },
    receipts: [{ id: 'r1' }],
    splits: [],
    ...overrides,
  }
}

describe('normalizeTx', () => {
  it('keeps amounts as exact decimal strings and retains receipts/splits', () => {
    const tx = normalizeTx(rawTx({
      splits: [{ id: 's1', amount: '-100.00', project: { id: 'p1', name: 'Acme Corp' }, categoryId: 'cat1', category: { name: 'Software' }, notes: null }],
    }))
    expect(tx.amount).toBe('-1234.56')
    expect(tx.receipts).toEqual([{ id: 'r1' }])
    expect(tx.splits).toHaveLength(1)
    expect(tx.splits[0].amount).toBe('-100.00')
    expect(tx.account).toEqual({ id: 'acc1', name: 'Checking', currency: 'EUR' })
  })

  it('defaults missing relations to null and invalid amounts to 0.00', () => {
    const tx = normalizeTx(rawTx({ amount: 'oops', project: null, payee: null, categoryRef: null, account: undefined }))
    expect(tx.amount).toBe('0.00')
    expect(tx.project).toBeNull()
    expect(tx.account.currency).toBe('USD')
  })

  it('falls back to the legacy workspace relation when canonical project is absent', () => {
    const tx = normalizeTx(rawTx({
      project: undefined,
      workspace: { id: 'legacy1', name: 'Legacy Co' },
      splits: [{ id: 's1', amount: '-10.00', workspace: { id: 'legacy1', name: 'Legacy Co' }, categoryId: 'cat1', category: { name: 'Software' }, notes: null }],
    }))
    expect(tx.project).toEqual({ id: 'legacy1', name: 'Legacy Co' })
    expect(tx.splits[0].project).toEqual({ id: 'legacy1', name: 'Legacy Co' })
  })

  it('prefers canonical project over legacy workspace, and canonical null takes precedence', () => {
    const canonical = normalizeTx(rawTx({
      project: { id: 'p1', name: 'Canonical Co' },
      workspace: { id: 'legacy1', name: 'Legacy Co' },
      splits: [{ id: 's1', amount: '-10.00', project: { id: 'p1', name: 'Canonical Co' }, workspace: { id: 'legacy1', name: 'Legacy Co' }, categoryId: 'cat1', category: { name: 'Software' }, notes: null }],
    }))
    expect(canonical.project).toEqual({ id: 'p1', name: 'Canonical Co' })
    expect(canonical.splits[0].project).toEqual({ id: 'p1', name: 'Canonical Co' })

    const unassigned = normalizeTx(rawTx({
      project: null,
      workspace: { id: 'legacy1', name: 'Legacy Co' },
      splits: [{ id: 's1', amount: '-10.00', project: null, workspace: { id: 'legacy1', name: 'Legacy Co' }, categoryId: 'cat1', category: { name: 'Software' }, notes: null }],
    }))
    expect(unassigned.project).toBeNull()
    expect(unassigned.splits[0].project).toBeNull()
    expect(matchingSplit(unassigned, 'legacy1')).toBeNull()
  })
})

describe('split-aware display amount', () => {
  it('uses the matching split portion for the project, parent amount otherwise', () => {
    const tx = normalizeTx(rawTx({
      project: null,
      splits: [
        { id: 's1', amount: '-400.00', project: { id: 'p1', name: 'Acme Corp' }, category: { name: 'Software' } },
        { id: 's2', amount: '-834.56', project: { id: 'p2', name: 'Other' }, category: null },
      ],
    }))
    expect(displayAmountString(tx, 'p1')).toBe('-400.00')
    expect(displayAmountString(tx, 'p9')).toBe('-1234.56')

    const item = txToLineItem(tx, 'p1')
    expect(item.unitPrice).toBe('400.00')
    expect(item.transactionId).toBe('tx1:s1')
  })
})

describe('txToLineItem', () => {
  it('converts a negative expense to a positive line with templated description', () => {
    const item = txToLineItem(normalizeTx(rawTx()), 'p1')
    expect(item.unitPrice).toBe('1234.56')
    expect(item.quantity).toBe('1')
    expect(item.transactionId).toBe('tx1')
    expect(item.description).toContain('Adobe')
    expect(item.description).toContain('Software')
    expect(item.description).toContain('Adobe Inc')
  })

  it('applies markup in Decimal', () => {
    const item = txToLineItem(normalizeTx(rawTx({ amount: -100 })), 'p1', { markupPercent: '10' })
    expect(item.unitPrice).toBe('110.00')
  })
})

describe('formatTxDate', () => {
  it('renders the UTC calendar day regardless of viewer timezone', () => {
    expect(formatTxDate('2026-01-05T00:00:00.000Z')).toBe('1/5/2026')
    expect(formatTxDate('2026-01-05')).toBe('1/5/2026')
  })
})

describe('checkCurrencies', () => {
  const eur = normalizeTx(rawTx()) as TxForPicker
  const usd = normalizeTx(rawTx({ id: 'tx2', account: { id: 'a2', name: 'USD acct', currency: 'USD' } })) as TxForPicker

  it('blocks mixed-currency selections', () => {
    const check = checkCurrencies([eur, usd])
    expect(check.blocked).toBe(true)
    expect(check.currencies).toEqual(['EUR', 'USD'])
  })

  it('warns (but does not block) on a single currency differing from the invoice', () => {
    const check = checkCurrencies([eur], 'USD')
    expect(check.blocked).toBe(false)
    expect(check.warning).toContain('EUR')
  })

  it('is silent when currencies match', () => {
    expect(checkCurrencies([eur], 'EUR').warning).toBeNull()
  })
})

describe('projectBadgeLabel', () => {
  it('always shows the project name, never a contact/display name', () => {
    expect(projectBadgeLabel(normalizeTx(rawTx()))).toBe('Acme Corp')
    expect(projectBadgeLabel(normalizeTx(rawTx({ project: null })))).toBeNull()
  })
})

describe('selection cache', () => {
  it('survives list replacement across tabs/searches and only drops toggled items', () => {
    const a = normalizeTx(rawTx({ id: 'a' }))
    const b = normalizeTx(rawTx({ id: 'b' }))
    const c = normalizeTx(rawTx({ id: 'c' }))
    let cache = new Map<string, TxForPicker>()
    cache = toggleCachedSelection(cache, a)
    cache = toggleCachedSelection(cache, b)
    // Simulate switching tab/search: new visible list replaces old entirely.
    cache = addAllToCache(cache, [c])
    expect(cacheToList(cache).map(t => t.id)).toEqual(['a', 'b', 'c'])
    cache = removeAllFromCache(cache, [a])
    expect(cacheToList(cache).map(t => t.id)).toEqual(['b', 'c'])
    cache = toggleCachedSelection(cache, b)
    expect(cacheToList(cache).map(t => t.id)).toEqual(['c'])
  })
})
