import { describe, expect, it } from 'vitest'
import { formatCents, parseMoneyToCents, targetProjectIdsOf } from './fmt'

describe('parseMoneyToCents', () => {
  it('parses signed decimals without float drift', () => {
    expect(parseMoneyToCents('2940.00')).toBe(294_000)
    expect(parseMoneyToCents('-12.34')).toBe(-1_234)
    expect(parseMoneyToCents('0.1')).toBe(10)
    expect(parseMoneyToCents('12')).toBe(1_200)
    expect(parseMoneyToCents('  12.5 ')).toBe(1_250)
  })

  it('rejects malformed and out-of-range input', () => {
    for (const bad of ['', 'abc', '12.345', '1,234', '10000000000000.00']) {
      expect(() => parseMoneyToCents(bad)).toThrow()
    }
  })
})

describe('targetProjectIdsOf', () => {
  it('reads canonical targetProjectIds first, including an empty list', () => {
    expect(targetProjectIdsOf({ targetProjectIds: ['p1'], targetWorkspaceIds: ['p1'] })).toEqual(['p1'])
    expect(targetProjectIdsOf({ targetProjectIds: [], targetWorkspaceIds: ['legacy-1'] })).toEqual([])
  })

  it('falls back to legacy targetWorkspaceIds and defaults to empty', () => {
    expect(targetProjectIdsOf({ targetWorkspaceIds: ['legacy-1'] })).toEqual(['legacy-1'])
    expect(targetProjectIdsOf({})).toEqual([])
    expect(targetProjectIdsOf(null)).toEqual([])
  })
})

describe('formatCents', () => {
  it('formats cents with grouping and sign', () => {
    expect(formatCents(294_000)).toBe('2,940.00')
    expect(formatCents(-1_234)).toBe('-12.34')
    expect(formatCents(0)).toBe('0.00')
    expect(formatCents(5)).toBe('0.05')
  })

  it('round-trips through parseMoneyToCents', () => {
    for (const cents of [0, 5, -12_345, 294_000, 1_000_000_000_000]) {
      expect(parseMoneyToCents(formatCents(cents).replaceAll(',', ''))).toBe(cents)
    }
  })
})
