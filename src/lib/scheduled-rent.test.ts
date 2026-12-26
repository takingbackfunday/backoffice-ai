import { describe, expect, it } from 'vitest'
import { formatScheduledRent, scheduledRent } from './scheduled-rent'

describe('scheduled monthly rent', () => {
  const leased = { status: 'LEASED', monthlyRent: 1650, leaseMonthlyRent: 1500, leaseCurrency: 'USD' }

  it('uses the lease amount for both the property and portfolio, without filling gaps from advertised rent', () => {
    const property = [leased, { ...leased, leaseMonthlyRent: null }, { ...leased, status: 'VACANT' }]
    const other = [{ ...leased, leaseMonthlyRent: 100.25 }]
    expect(formatScheduledRent(property)).toBe('$1,500')
    expect(formatScheduledRent([...property, ...other])).toBe('$1,600.25')
  })

  it('keeps currencies separate and distinguishes a zero rate from missing terms', () => {
    const totals = scheduledRent([leased, { ...leased, leaseCurrency: 'EUR', leaseMonthlyRent: 0 }])
    expect(totals.get('EUR')?.toFixed(2)).toBe('0.00')
    expect(totals.get('USD')?.toFixed(2)).toBe('1500.00')
    expect(formatScheduledRent([{ ...leased, leaseCurrency: null }])).toBe('—')
  })
})
