import { describe, expect, it } from 'vitest'
import {
  accountDistinguishingRef,
  accountMonthTransactionsHref,
  accountTransactionsHref,
  accountUploadHref,
  monthRangeUtc,
} from './account-links'

describe('accountDistinguishingRef', () => {
  it('prefers the trimmed owner hint over the short id reference', () => {
    expect(accountDistinguishingRef({ id: 'acc-123456', bankAccountHint: ' 4321 ' })).toBe('4321')
  })

  it('falls back to the short id reference when the hint is missing or blank', () => {
    expect(accountDistinguishingRef({ id: 'acc-123456' })).toBe('#123456')
    expect(accountDistinguishingRef({ id: 'acc-123456', bankAccountHint: null })).toBe('#123456')
    expect(accountDistinguishingRef({ id: 'acc-123456', bankAccountHint: '   ' })).toBe('#123456')
  })
})

describe('monthRangeUtc', () => {
  it('gives the current UTC month bounds', () => {
    expect(monthRangeUtc(new Date('2026-12-27T10:00:00.000Z'), 0)).toEqual({
      dateFrom: '2026-12-01',
      dateTo: '2026-12-31',
    })
  })

  it('gives the previous month bounds across a year boundary', () => {
    expect(monthRangeUtc(new Date('2026-01-15T00:00:00.000Z'), -1)).toEqual({
      dateFrom: '2025-12-01',
      dateTo: '2025-12-31',
    })
  })

  it('handles February in leap and non-leap years', () => {
    expect(monthRangeUtc(new Date('2024-02-10T00:00:00.000Z'), 0).dateTo).toBe('2024-02-29')
    expect(monthRangeUtc(new Date('2026-02-10T00:00:00.000Z'), 0).dateTo).toBe('2026-02-28')
  })
})

describe('account row hrefs', () => {
  it('links the account name to its filtered transactions, encoded', () => {
    expect(accountTransactionsHref('acc 1/x')).toBe('/transactions?accountId=acc%201%2Fx')
  })

  it('links a month with explicit bounds and returnTo=/bank-accounts', () => {
    const href = accountMonthTransactionsHref('acc-1', new Date('2026-12-27T10:00:00.000Z'), -1)
    expect(href).toBe(
      '/transactions?accountId=acc-1&dateFrom=2026-11-01&dateTo=2026-11-30&returnTo=%2Fbank-accounts',
    )
  })

  it('links uploads to the upload surface preselected for that account', () => {
    expect(accountUploadHref('acc-1')).toBe('/upload?accountId=acc-1')
  })
})
