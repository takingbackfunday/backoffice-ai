import { describe, expect, it } from 'vitest'
import { deriveSuggestedKeyword, importFact, isSpecificKeyword, reviewRuleUuid, ruleOfferSummary } from './review-rules'
import { RuleOfferPreviewBodySchema } from './review-schemas'

describe('Review Payee drafts', () => {
  it('requires a Payee and 1–10 distinct trimmed variants, separate from legacy keyword input', () => {
    const draft = { payeeId: 'p1', variants: [' Bright Cleaning ', 'x'.repeat(200)] }
    expect(RuleOfferPreviewBodySchema.parse(draft)).toMatchObject({ variants: ['Bright Cleaning', 'x'.repeat(200)] })
    for (const value of [
      { ...draft, payeeId: ' ' }, { variants: draft.variants }, { ...draft, keyword: 'Bright' },
      { ...draft, variants: [] }, { ...draft, variants: ['bright', ' Bright '] },
      { ...draft, variants: ['x'.repeat(201)] }, { ...draft, variants: Array.from({ length: 11 }, (_, i) => `Bright ${i}`) },
      { ...draft, excludedIds: [] }, { ...draft, categoryId: 'unreviewed' },
    ]) expect(RuleOfferPreviewBodySchema.safeParse(value).success).toBe(false)
  })
})

describe('deriveSuggestedKeyword', () => {
  it('finds the shared merchant phrase with numbers stripped', () => {
    expect(deriveSuggestedKeyword(['Bright Cleaning 20001', 'Bright Cleaning 20002', 'Bright Cleaning -7']))
      .toBe('Bright Cleaning')
  })

  it('trims generic banking words from the edges', () => {
    expect(deriveSuggestedKeyword(['POS PURCHASE BRIGHT CLEANING 1234', 'ACH DEBIT BRIGHT CLEANING 9876']))
      .toBe('BRIGHT CLEANING')
  })

  it('returns null for mixed merchants', () => {
    expect(deriveSuggestedKeyword(['Bright Cleaning 20001', 'Harbor Repairs 30001'])).toBeNull()
  })

  it('returns null when only generic banking words are shared', () => {
    expect(deriveSuggestedKeyword(['POS Purchase 1111', 'POS Purchase 2222'])).toBeNull()
  })

  it('returns null for phrases under four characters', () => {
    expect(deriveSuggestedKeyword(['ABC 1111', 'ABC 2222'])).toBeNull()
  })

  it('falls back to the longest verbatim shared token sequence', () => {
    // "Bright Cleaning" joined is not a substring of the hyphenated row, but
    // the single shared token "Cleaning" is.
    expect(deriveSuggestedKeyword(['Bright-Cleaning 20001', 'Bright Cleaning 20002'])).toBe('Cleaning')
  })

  it('returns null for no descriptions', () => {
    expect(deriveSuggestedKeyword([])).toBeNull()
  })

  it('never exceeds 120 chars, shrinking on a token boundary and re-verifying', () => {
    // Shared phrase well over 120 chars of plain letters.
    const phrase = Array.from({ length: 25 }, (_, i) => `word${'ab'.repeat(3)}${String.fromCharCode(97 + (i % 26))}${'z'.repeat(4)}`)
    const descriptions = phrase.join(' ')
    expect(descriptions.length).toBeGreaterThan(120)
    const result = deriveSuggestedKeyword([`${descriptions} 1111`, `${descriptions} 2222`])
    expect(result).not.toBeNull()
    expect(result!.length).toBeLessThanOrEqual(120)
    // The truncated phrase is still a verbatim substring of both rows.
    expect(descriptions.toLowerCase()).toContain(result!.toLowerCase())
  })

  it('returns null when the only shared token itself exceeds 120 chars', () => {
    const long = 'a'.repeat(130)
    expect(deriveSuggestedKeyword([`${long} 1111`, `${long} 2222`])).toBeNull()
  })
})

describe('isSpecificKeyword', () => {
  it('accepts a merchant phrase', () => {
    expect(isSpecificKeyword('Bright Cleaning')).toBe(true)
  })

  it('rejects short, generic-only and overlong keywords', () => {
    expect(isSpecificKeyword('Br')).toBe(false)
    expect(isSpecificKeyword('POS Purchase')).toBe(false)
    expect(isSpecificKeyword('payment transfer')).toBe(false)
    expect(isSpecificKeyword('x'.repeat(121))).toBe(false)
    expect(isSpecificKeyword('123456')).toBe(false)
  })
})

describe('importFact', () => {
  it('mirrors import rows: no payee name, stored notes, empty tags', () => {
    const fact = importFact({
      description: 'Bright Cleaning', notes: 'invoice-9', amount: -60,
      date: new Date('2026-12-01T00:00:00.000Z'), account: { name: 'Checking', currency: 'USD' },
    })
    // Decimal-shaped amount crosses via toDisplay in the builder; a plain
    // number is passed through untouched.
    expect(fact.payeeName).toBeNull()
    expect(fact.notes).toBe('invoice-9')
    expect(fact.tags).toEqual([])
    expect(fact.rawDescription).toBe('Bright Cleaning')
    expect(fact.accountName).toBe('Checking')
    expect(fact.currency).toBe('USD')
    expect(fact.amount).toBe(-60)
  })
})

describe('ruleOfferSummary', () => {
  it('names only the keyword and category, never asserting a project assignment', () => {
    expect(ruleOfferSummary('Bright Cleaning', 'Cleaning'))
      .toBe('When description contains "Bright Cleaning", set category to Cleaning')
  })
})

describe('reviewRuleUuid', () => {
  it('is a stable lowercase UUID per owner and receipt', () => {
    const a = reviewRuleUuid('user-1', 'receipt-1')
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(a).toBe(reviewRuleUuid('user-1', 'receipt-1'))
    expect(a).not.toBe(reviewRuleUuid('user-2', 'receipt-1'))
    expect(a).not.toBe(reviewRuleUuid('user-1', 'receipt-2'))
  })
})
