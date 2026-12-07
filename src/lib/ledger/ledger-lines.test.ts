import { describe, expect, it } from 'vitest'
import { TaxCloseError } from '@/lib/tax-close/types'
import {
  expandLedgerLine,
  ledgerLineId,
  loadLedgerLines,
  orderSplitLines,
  type LedgerLineSource,
  type LedgerLineSplitSource,
} from './ledger-lines'

const source = (overrides: Partial<LedgerLineSource> = {}): LedgerLineSource => ({
  transactionId: 'tx-1',
  accountId: 'acct-1',
  date: '2026-01-15',
  amountCents: 160_000,
  categoryId: 'cat-rent',
  workspaceId: 'ws-property',
  payeeId: 'payee-1',
  description: 'Rent January',
  ...overrides,
})

const split = (overrides: Partial<LedgerLineSplitSource> = {}): LedgerLineSplitSource => ({
  id: 'split-1',
  amountCents: 180_000,
  categoryId: 'cat-rent',
  workspaceId: 'ws-property',
  sortOrder: 0,
  ...overrides,
})

describe('expandLedgerLine', () => {
  it('yields one line for an unsplit row, with lineId = transactionId', () => {
    const lines = expandLedgerLine(source())
    expect(lines).toEqual([{
      lineId: 'tx-1',
      transactionId: 'tx-1',
      splitId: null,
      accountId: 'acct-1',
      date: '2026-01-15',
      amountCents: 160_000,
      categoryId: 'cat-rent',
      workspaceId: 'ws-property',
      payeeId: 'payee-1',
      description: 'Rent January',
    }])
  })

  it('treats an empty splits array as an unsplit row (Checkpoint E runs without B)', () => {
    expect(expandLedgerLine(source({ splits: [] }))).toHaveLength(1)
    expect(expandLedgerLine(source({ splits: [] }))[0].splitId).toBeNull()
  })

  it('yields one line per split and none for the parent, keeping mixed signs exact', () => {
    const lines = expandLedgerLine(source({
      splits: [
        split({ id: 'split-rent', amountCents: 180_000, categoryId: 'cat-rent' }),
        split({ id: 'split-repair', amountCents: -20_000, categoryId: 'cat-repair', workspaceId: 'ws-property' }),
      ],
    }))
    expect(lines.map((line) => line.lineId)).toEqual(['tx-1:split-rent', 'tx-1:split-repair'])
    expect(lines.map((line) => line.amountCents)).toEqual([180_000, -20_000])
    expect(lines.every((line) => line.transactionId === 'tx-1' && line.accountId === 'acct-1' && line.date === '2026-01-15')).toBe(true)
    expect(lines.every((line) => line.payeeId === 'payee-1' && line.description === 'Rent January')).toBe(true)
    expect(lines.map((line) => [line.splitId, line.categoryId, line.workspaceId])).toEqual([
      ['split-rent', 'cat-rent', 'ws-property'],
      ['split-repair', 'cat-repair', 'ws-property'],
    ])
  })

  it('orders split lines by sortOrder, then id — deterministically', () => {
    const lines = expandLedgerLine(source({
      splits: [
        split({ id: 'b', sortOrder: 1 }),
        split({ id: 'a', sortOrder: 1 }),
        split({ id: 'c', sortOrder: 0 }),
      ],
    }))
    expect(lines.map((line) => line.splitId)).toEqual(['c', 'a', 'b'])
  })

  it('does not mutate the input split order', () => {
    const splits = [split({ id: 'b', sortOrder: 1 }), split({ id: 'a', sortOrder: 0 })]
    orderSplitLines(splits)
    expandLedgerLine(source({ splits }))
    expect(splits.map((row) => row.id)).toEqual(['b', 'a'])
  })

  it('keeps a single split row as a split row (parent excluded)', () => {
    const lines = expandLedgerLine(source({ splits: [split({ id: 'only', amountCents: 160_000 })] }))
    expect(lines.map((line) => line.lineId)).toEqual(['tx-1:only'])
  })

  it('rejects non-integer cents', () => {
    expect(() => expandLedgerLine(source({ amountCents: 1.5 }))).toThrow(TaxCloseError)
    expect(() => expandLedgerLine(source({ splits: [split({ amountCents: 1.5 })] }))).toThrow(TaxCloseError)
  })
})

describe('ledgerLineId', () => {
  it('is the transaction id for unsplit lines and transactionId:splitId for splits', () => {
    expect(ledgerLineId('tx-1', null)).toBe('tx-1')
    expect(ledgerLineId('tx-1', undefined)).toBe('tx-1')
    expect(ledgerLineId('tx-1', 's-9')).toBe('tx-1:s-9')
  })
})

describe('loadLedgerLines', () => {
  it('preserves row order and expands each row independently', () => {
    const lines = loadLedgerLines([
      source({ transactionId: 'tx-1', splits: [split({ id: 's1', amountCents: 60_000 }), split({ id: 's2', amountCents: 100_000 })] }),
      source({ transactionId: 'tx-2' }),
    ])
    expect(lines.map((line) => line.lineId)).toEqual(['tx-1:s1', 'tx-1:s2', 'tx-2'])
  })
})

// ── Gate 1 property test: expansion preserves the ledger total ──────────────

function mulberry32(seed: number) {
  let state = seed
  return () => {
    state |= 0
    state = (state + 0x6D2B79F5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

/** Split `amount` into `count` non-zero signed parts that sum to it exactly. */
function splitParts(random: () => number, amount: number, count: number): number[] {
  for (;;) {
    const parts: number[] = []
    for (let index = 1; index < count; index += 1) {
      const magnitude = 1 + Math.floor(random() * 1_000_000)
      parts.push(random() < 0.5 ? -magnitude : magnitude)
    }
    const last = amount - parts.reduce((sum, value) => sum + value, 0)
    if (last !== 0) return [...parts, last]
  }
}

describe('ledger-line expansion — Σ preservation property test (gate 1)', () => {
  it('keeps Σ lines === Σ transactions across 200 random fixtures', () => {
    const random = mulberry32(20261207)
    for (let fixture = 0; fixture < 200; fixture += 1) {
      const rows: LedgerLineSource[] = []
      const expectedLineCount = { lines: 0, totalCents: 0 }
      const rowCount = 1 + Math.floor(random() * 8)
      for (let index = 0; index < rowCount; index += 1) {
        const magnitude = 1 + Math.floor(random() * 5_000_000)
        const amount = random() < 0.5 ? -magnitude : magnitude
        const splitCount = random() < 0.5 ? 0 : 2 + Math.floor(random() * 5)
        const row: LedgerLineSource = source({
          transactionId: `fx${fixture}-tx${index}`,
          amountCents: amount,
          splits: splitCount === 0 ? undefined : splitParts(random, amount, splitCount).map((part, order) => split({
            id: `fx${fixture}-s${index}-${order}`,
            amountCents: part,
            sortOrder: splitCount - order, // deliberately unordered input
          })),
        })
        rows.push(row)
        expectedLineCount.lines += splitCount === 0 ? 1 : splitCount
        expectedLineCount.totalCents += amount
      }
      const lines = loadLedgerLines(rows)
      expect(lines).toHaveLength(expectedLineCount.lines)
      expect(lines.reduce((sum, line) => sum + line.amountCents, 0)).toBe(expectedLineCount.totalCents)
      expect(new Set(lines.map((line) => line.lineId)).size).toBe(lines.length)
      for (const line of lines) {
        if (line.splitId) expect(line.lineId).toBe(`${line.transactionId}:${line.splitId}`)
        else expect(line.lineId).toBe(line.transactionId)
      }
    }
  })
})
