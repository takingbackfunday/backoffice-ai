import { describe, it, expect } from 'vitest'
import { hasMakeRuleOffer, mergeSnap, type MakeRuleSnapType } from './make-rule-snap'

const categoryEdit = {
  description: 'AMZN MKTP DE',
  categoryId: 'cat-1',
  categoryName: 'Groceries',
}

const payeeEdit = {
  description: 'AMZN MKTP DE',
  payeeId: 'pay-1',
  payeeName: 'Amazon',
}

describe('mergeSnap', () => {
  it('builds a snap from a single edit with nulls for untouched fields', () => {
    expect(mergeSnap(null, categoryEdit)).toEqual({
      description: 'AMZN MKTP DE',
      payeeId: null,
      payeeName: null,
      categoryId: 'cat-1',
      categoryName: 'Groceries',
    } satisfies MakeRuleSnapType)
  })

  it('keeps the earlier payee when a later category-only edit omits payee fields', () => {
    const prev = mergeSnap(null, payeeEdit)
    const merged = mergeSnap(prev, categoryEdit)
    expect(merged.payeeId).toBe('pay-1')
    expect(merged.payeeName).toBe('Amazon')
    expect(merged.categoryId).toBe('cat-1')
    expect(merged.categoryName).toBe('Groceries')
  })

  it('keeps the earlier category when a later payee-only edit omits category fields', () => {
    const prev = mergeSnap(null, categoryEdit)
    const merged = mergeSnap(prev, payeeEdit)
    expect(merged.categoryId).toBe('cat-1')
    expect(merged.categoryName).toBe('Groceries')
    expect(merged.payeeId).toBe('pay-1')
    expect(merged.payeeName).toBe('Amazon')
  })

  it('preserves both explicit edits in either order', () => {
    const catThenPayee = mergeSnap(mergeSnap(null, categoryEdit), payeeEdit)
    const payeeThenCat = mergeSnap(mergeSnap(null, payeeEdit), categoryEdit)
    expect(catThenPayee).toEqual(payeeThenCat)
    expect(hasMakeRuleOffer(catThenPayee)).toBe(true)
  })

  it('never captures ambient fields that the caller omits', () => {
    const merged = mergeSnap(undefined, payeeEdit)
    expect(merged.payeeId).toBe('pay-1')
    expect(merged.categoryId).toBeNull()
    expect(merged.categoryName).toBeNull()
  })

  it('explicit null payee clear does not resurrect the earlier payee or leave its name behind', () => {
    const prev = mergeSnap(null, payeeEdit)
    const merged = mergeSnap(prev, {
      description: prev.description,
      payeeId: null,
      payeeName: null,
    })
    expect(merged).toEqual({
      description: 'AMZN MKTP DE',
      payeeId: null,
      payeeName: null,
      categoryId: null,
      categoryName: null,
    })
  })

  it('explicit null category clear does not resurrect the earlier category', () => {
    const prev = mergeSnap(mergeSnap(null, payeeEdit), categoryEdit)
    const merged = mergeSnap(prev, {
      description: prev.description,
      categoryId: null,
      categoryName: null,
    })
    expect(merged.categoryId).toBeNull()
    expect(merged.categoryName).toBeNull()
    // Payee was untouched by the category clear and remains.
    expect(merged.payeeId).toBe('pay-1')
    expect(merged.payeeName).toBe('Amazon')
  })

  it('treats explicit undefined fields like omitted (untouched) fields', () => {
    const prev = mergeSnap(null, categoryEdit)
    const merged = mergeSnap(prev, {
      description: prev.description,
      payeeId: undefined,
      payeeName: undefined,
      categoryId: 'cat-2',
      categoryName: 'Dining',
    })
    expect(merged.categoryId).toBe('cat-2')
    expect(merged.categoryName).toBe('Dining')
    expect(merged.payeeId).toBeNull()
    expect(merged.payeeName).toBeNull()
  })

  it('does not pair a replacement payeeId with a stale previous payeeName', () => {
    const prev = mergeSnap(null, payeeEdit)
    const merged = mergeSnap(prev, { description: prev.description, payeeId: 'pay-2' })
    expect(merged.payeeId).toBe('pay-2')
    expect(merged.payeeName).toBeNull()
  })

  it('lets a later non-null value overwrite an earlier one', () => {
    const prev = mergeSnap(null, payeeEdit)
    const merged = mergeSnap(prev, {
      description: 'AMZN MKTP DE',
      payeeId: 'pay-2',
      payeeName: 'Amazon Marketplace',
    })
    expect(merged.payeeId).toBe('pay-2')
    expect(merged.payeeName).toBe('Amazon Marketplace')
  })

  it('always takes the latest description', () => {
    const prev = mergeSnap(null, payeeEdit)
    const merged = mergeSnap(prev, { ...categoryEdit, description: 'PAYPAL *AMZN' })
    expect(merged.description).toBe('PAYPAL *AMZN')
  })

  it('handles undefined prev fields like null', () => {
    const merged = mergeSnap(undefined, payeeEdit)
    expect(merged).toEqual({
      description: 'AMZN MKTP DE',
      payeeId: 'pay-1',
      payeeName: 'Amazon',
      categoryId: null,
      categoryName: null,
    } satisfies MakeRuleSnapType)
  })
})

describe('hasMakeRuleOffer', () => {
  it('is false for null/undefined or a description-only snap with cleared fields', () => {
    expect(hasMakeRuleOffer(null)).toBe(false)
    expect(hasMakeRuleOffer(undefined)).toBe(false)
    expect(hasMakeRuleOffer({
      description: 'AMZN',
      payeeId: null,
      payeeName: null,
      categoryId: null,
      categoryName: null,
    })).toBe(false)
  })

  it('is false for whitespace-only payee/category ids and names', () => {
    expect(hasMakeRuleOffer({
      description: 'AMZN',
      payeeId: '  ',
      payeeName: null,
      categoryId: '',
      categoryName: ' ',
    })).toBe(false)
  })

  it('is true when either a payee or a category is present', () => {
    const base = { description: 'AMZN', payeeId: null, payeeName: null, categoryId: null, categoryName: null }
    expect(hasMakeRuleOffer({ ...base, categoryId: 'cat-1' })).toBe(true)
    expect(hasMakeRuleOffer({ ...base, payeeId: 'pay-1' })).toBe(true)
  })
})
