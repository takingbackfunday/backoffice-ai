import { describe, it, expect } from 'vitest'
import { calcSubtotal, calcTaxAmount, dedupeLineItems, parseDecimalValue, type LineItemLike } from './invoice-math'

function item(overrides: Partial<LineItemLike>): LineItemLike {
  return { description: 'Work', quantity: '1', unitPrice: '0', isTaxLine: false, ...overrides }
}

describe('calcSubtotal (Decimal)', () => {
  it('sums 0.10 x 3 exactly without float artefacts', () => {
    const total = calcSubtotal([item({ quantity: '3', unitPrice: '0.10' })])
    expect(total).toBe(0.3)
  })

  it('excludes tax lines and blank descriptions, treats invalid numbers as 0', () => {
    const total = calcSubtotal([
      item({ unitPrice: '100' }),
      item({ unitPrice: '50', isTaxLine: true }),
      item({ description: '  ', unitPrice: '25' }),
      item({ quantity: 'oops', unitPrice: '10' }),
    ])
    expect(total).toBe(100)
  })

  it('supports fractional quantities (0.001 steps)', () => {
    expect(calcSubtotal([item({ quantity: '1.5', unitPrice: '33.33' })])).toBe(50) // 49.995 -> 50.00 (half-up cents)
  })
})

describe('calcTaxAmount (Decimal)', () => {
  it('percent tax rounds to cents', () => {
    expect(calcTaxAmount({ taxEnabled: true, taxMode: 'percent', taxRate: '20' }, 49.99)).toBe(10)
  })

  it('flat tax ignores subtotal and disabled tax is 0', () => {
    expect(calcTaxAmount({ taxEnabled: true, taxMode: 'flat', taxRate: '7.5' }, 1000)).toBe(7.5)
    expect(calcTaxAmount({ taxEnabled: false, taxMode: 'percent', taxRate: '20' }, 1000)).toBe(0)
  })
})

describe('parseDecimalValue', () => {
  it('rejects comma decimals and junk instead of silently corrupting them', () => {
    expect(parseDecimalValue('12,50').toNumber()).toBe(0)
    expect(parseDecimalValue('').toNumber()).toBe(0)
    expect(parseDecimalValue('12.50').toNumber()).toBe(12.5)
  })
})

describe('dedupeLineItems', () => {
  it('drops incoming items already present by transactionId and repeats within the batch', () => {
    const existing = [item({ transactionId: 'tx1' })]
    const incoming = [
      item({ transactionId: 'tx1' }),
      item({ transactionId: 'tx2' }),
      item({ transactionId: 'tx2' }),
      item({ description: 'manual, no tx id' }),
    ]
    expect(dedupeLineItems(existing, incoming)).toHaveLength(2)
  })
})
