import { describe, expect, it } from 'vitest'
import {
  accountFilterOptions,
  accountOptionLabel,
  isAccountActive,
  type TransactionAccountOption,
} from './transaction-account'

const checkingA: TransactionAccountOption = {
  id: 'acct-a', name: 'Checking', currency: 'USD', institution: { name: 'Example Bank' }, archivedAt: null,
}
const checkingB: TransactionAccountOption = {
  id: 'acct-b', name: 'Checking', currency: 'USD', institutionName: 'Other Bank', archivedAt: '2026-01-01T00:00:00.000Z',
}
const savings: TransactionAccountOption = { id: 'acct-c', name: 'Savings' }

describe('isAccountActive', () => {
  it('treats a null/absent archivedAt as active and a timestamp as archived', () => {
    expect(isAccountActive(checkingA)).toBe(true)
    expect(isAccountActive(checkingB)).toBe(false)
    expect(isAccountActive(savings)).toBe(true)
  })

  it('distinguishes even identical account labels', () => {
    const labels = accountFilterOptions([checkingA, { ...checkingA, id: 'acct-b' }])
    expect(labels[0].label).not.toEqual(labels[1].label)
  })
})

describe('accountOptionLabel', () => {
  it('disambiguates same-name accounts by institution and currency', () => {
    expect(accountOptionLabel(checkingA)).toBe('Checking · Example Bank · USD')
    expect(accountOptionLabel(checkingB)).toBe('Checking · Other Bank · USD · Archived')
  })

  it('falls back to the bare name when institution/currency are unknown', () => {
    expect(accountOptionLabel(savings)).toBe('Savings')
  })
})

describe('accountFilterOptions', () => {
  it('keys options by account ID so same-name accounts stay distinct', () => {
    expect(accountFilterOptions([checkingA, checkingB])).toEqual([
      { value: 'acct-a', label: 'Checking · Example Bank · USD' },
      { value: 'acct-b', label: 'Checking · Other Bank · USD · Archived' },
    ])
  })
})
