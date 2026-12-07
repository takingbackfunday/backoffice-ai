import { describe, expect, it } from 'vitest'
import { TaxCloseError } from '@/lib/tax-close/types'
import {
  HAS_SPLITS,
  SPLIT_LINE_MAX,
  SPLIT_REVISION_CONFLICT,
  assignSplitSortOrder,
  hasSplitsRefusal,
  nextSplitRevision,
  splitParentClearPatch,
  splitRevisionRefusal,
  splitSaveIntent,
  unsplitParentPatch,
  validateSplits,
  validateUnsplitLine,
  type SplitLineInput,
  type SplitOwnership,
} from './splits'

const ownership: SplitOwnership = {
  categoryIds: new Set(['cat-rent', 'cat-repair']),
  workspaceIds: new Set(['ws-property']),
  debtIds: new Set(['debt-vehicle']),
}

describe('validateSplits', () => {
  it('accepts the canonical mixed-sign example: +$1,800 rent / -$200 repair against +$1,600', () => {
    const result = validateSplits({
      parentAmountCents: 160_000,
      lines: [
        { amountCents: 180_000, categoryId: 'cat-rent', workspaceId: 'ws-property' },
        { amountCents: -20_000, categoryId: 'cat-repair', workspaceId: 'ws-property' },
      ],
      ownership,
    })
    expect(result).toEqual({ ok: true, differenceCents: 0, errors: [], unownedIds: [] })
  })

  it('requires the exact sum — one cent off fails', () => {
    const result = validateSplits({ parentAmountCents: 10_000, lines: [{ amountCents: 6_000 }, { amountCents: 3_999 }] })
    expect(result.ok).toBe(false)
    expect(result.differenceCents).toBe(1)
    expect(result.errors.join(' ')).toContain('off by 1 cents')
  })

  it('rejects zero lines, one line, and more than the maximum', () => {
    expect(validateSplits({ parentAmountCents: 100, lines: [] }).ok).toBe(false)
    expect(validateSplits({ parentAmountCents: 100, lines: [{ amountCents: 100 }] }).errors.join(' ')).toContain('between 2 and 50')
    const tooMany = Array.from({ length: SPLIT_LINE_MAX + 1 }, () => ({ amountCents: 2 }))
    expect(validateSplits({ parentAmountCents: 2 * (SPLIT_LINE_MAX + 1), lines: tooMany }).ok).toBe(false)
  })

  it('accepts exactly 50 lines and rejects a zero-amount line even when the sum matches', () => {
    const fifty = Array.from({ length: 50 }, () => ({ amountCents: 2 }))
    expect(validateSplits({ parentAmountCents: 100, lines: fifty }).ok).toBe(true)
    const withZero = validateSplits({ parentAmountCents: 100, lines: [{ amountCents: 0 }, { amountCents: 100 }] })
    expect(withZero.ok).toBe(false)
    expect(withZero.errors.join(' ')).toContain('must be non-zero')
  })

  it('allows a zero-amount parent when the mixed-sign lines sum to it exactly', () => {
    expect(validateSplits({ parentAmountCents: 0, lines: [{ amountCents: 5_000 }, { amountCents: -5_000 }] }).ok).toBe(true)
  })

  it('reports foreign category, workspace and debt ids without throwing', () => {
    const result = validateSplits({
      parentAmountCents: 100,
      lines: [
        { amountCents: 60, categoryId: 'cat-rent', workspaceId: 'ws-property', debtId: 'debt-vehicle' },
        { amountCents: 40, categoryId: 'cat-foreign', workspaceId: 'ws-foreign', debtId: 'debt-foreign' },
      ],
      ownership,
    })
    expect(result.ok).toBe(false)
    expect(result.unownedIds).toEqual(['cat-foreign', 'ws-foreign', 'debt-foreign'])
  })

  it('treats null references as always owned', () => {
    const result = validateSplits({ parentAmountCents: 100, lines: [{ amountCents: 60 }, { amountCents: 40, categoryId: null, workspaceId: null, debtId: null }], ownership })
    expect(result).toEqual({ ok: true, differenceCents: 0, errors: [], unownedIds: [] })
  })

  it('refuses a matched movement leg (SDD §3.9)', () => {
    const result = validateSplits({ parentAmountCents: 100, lines: [{ amountCents: 60 }, { amountCents: 40 }], matchedMovement: true })
    expect(result.ok).toBe(false)
    expect(result.errors).toContain('a matched movement leg cannot be split')
  })

  it('throws on non-integer cents instead of silently rounding', () => {
    expect(() => validateSplits({ parentAmountCents: 100, lines: [{ amountCents: 60.5 }, { amountCents: 39.5 }] })).toThrow(TaxCloseError)
  })
})

describe('validateUnsplitLine', () => {
  it('accepts the single line only when it equals the parent amount (Transaction.amount is immutable)', () => {
    expect(validateUnsplitLine({ parentAmountCents: 160_000, line: { amountCents: 160_000, categoryId: 'cat-rent' } }).ok).toBe(true)
    const mismatch = validateUnsplitLine({ parentAmountCents: 160_000, line: { amountCents: 180_000 } })
    expect(mismatch.ok).toBe(false)
    expect(mismatch.differenceCents).toBe(-20_000)
    expect(mismatch.errors.join(' ')).toContain('must equal the transaction amount')
  })

  it('rejects a zero or foreign line', () => {
    expect(validateUnsplitLine({ parentAmountCents: 0, line: { amountCents: 0 } }).ok).toBe(false)
    expect(validateUnsplitLine({ parentAmountCents: 100, line: { amountCents: 100, categoryId: 'cat-foreign' }, ownership }).unownedIds).toEqual(['cat-foreign'])
  })
})

describe('split save intent — pinned semantics', () => {
  it('classifies 0 / 1 / 2-50 / 51+ lines', () => {
    expect(splitSaveIntent(0)).toMatchObject({ kind: 'INVALID' })
    expect(splitSaveIntent(1)).toEqual({ kind: 'UNSPLIT' })
    expect(splitSaveIntent(2)).toEqual({ kind: 'SPLIT' })
    expect(splitSaveIntent(SPLIT_LINE_MAX)).toEqual({ kind: 'SPLIT' })
    expect(splitSaveIntent(SPLIT_LINE_MAX + 1)).toMatchObject({ kind: 'INVALID' })
  })

  it('clears the parent while split and promotes the line when unsplit (legacy label never restored)', () => {
    expect(splitParentClearPatch()).toEqual({ categoryId: null, category: null, workspaceId: null })
    expect(unsplitParentPatch({ amountCents: 100, categoryId: 'cat-rent', workspaceId: 'ws-property' })).toEqual({
      categoryId: 'cat-rent',
      category: null,
      workspaceId: 'ws-property',
    })
    expect(unsplitParentPatch({ amountCents: 100 })).toEqual({ categoryId: null, category: null, workspaceId: null })
  })

  it('assigns sortOrder 0..n-1 from the write order without mutating the input', () => {
    const lines: SplitLineInput[] = [{ amountCents: 60 }, { amountCents: 40 }]
    const ordered = assignSplitSortOrder(lines)
    expect(ordered.map((line) => line.sortOrder)).toEqual([0, 1])
    expect(lines.map((line) => line.sortOrder)).toEqual([undefined, undefined])
  })
})

describe('refusal predicates', () => {
  it('refuses category/project writers on split parents with HAS_SPLITS', () => {
    expect(hasSplitsRefusal(true)?.code).toBe(HAS_SPLITS)
    expect(hasSplitsRefusal(false)).toBeNull()
  })

  it('CAS: a matching revision passes, a stale one conflicts, and writes increment by exactly one', () => {
    expect(splitRevisionRefusal(3, 3)).toBeNull()
    expect(splitRevisionRefusal(2, 3)?.code).toBe(SPLIT_REVISION_CONFLICT)
    expect(() => splitRevisionRefusal(-1, 0)).toThrow(TaxCloseError)
    expect(nextSplitRevision(0)).toBe(1)
    expect(nextSplitRevision(41)).toBe(42)
    expect(() => nextSplitRevision(1.5)).toThrow(TaxCloseError)
  })
})

// ── Gate 1 property test: the Σ invariant ───────────────────────────────────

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

describe('split Σ invariant — property test (gate 1)', () => {
  it('accepts every exact mixed-sign decomposition and rejects any single-cent mutation', () => {
    const random = mulberry32(42)
    for (let fixture = 0; fixture < 300; fixture += 1) {
      const magnitude = 1 + Math.floor(random() * 10_000_000)
      const parentAmountCents = random() < 0.5 ? -magnitude : magnitude
      const lineCount = 2 + Math.floor(random() * 49)
      const amounts = splitParts(random, parentAmountCents, lineCount)
      const lines: SplitLineInput[] = amounts.map((amountCents) => ({ amountCents }))

      const valid = validateSplits({ parentAmountCents, lines })
      expect(valid.ok).toBe(true)
      expect(valid.differenceCents).toBe(0)

      const mutated = [...lines]
      const target = Math.floor(random() * lineCount)
      const delta = (random() < 0.5 ? -1 : 1) * (1 + Math.floor(random() * 999))
      mutated[target] = { ...mutated[target], amountCents: mutated[target].amountCents + delta }
      const invalid = validateSplits({ parentAmountCents, lines: mutated })
      expect(invalid.ok).toBe(false)
      expect(invalid.differenceCents).toBe(-delta)
    }
  })

  it('never accepts a decomposition that dropped a line (the difference surfaces exactly)', () => {
    const random = mulberry32(7)
    for (let fixture = 0; fixture < 100; fixture += 1) {
      const amount = 1 + Math.floor(random() * 2_000_000)
      const parts = splitParts(random, amount, 2 + Math.floor(random() * 4))
      const subset = parts.filter((_, index) => index !== 0)
      const remaining = subset.reduce((sum, value) => sum + value, 0)
      const result = validateSplits({ parentAmountCents: amount, lines: subset.map((amountCents) => ({ amountCents })) })
      expect(result.differenceCents).toBe(amount - remaining)
      expect(result.ok).toBe(false)
    }
  })
})
