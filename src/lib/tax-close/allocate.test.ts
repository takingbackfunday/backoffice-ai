import { describe, expect, it } from 'vitest'
import {
  AllocationLineInput, allocationEffects, unresolvedLineFor, validateAllocationSet,
} from './allocate'

const receipt = { transactionId: 'tx-2940', currency: 'USD', amountCents: 294_000 }

describe('validateAllocationSet — Rule 2', () => {
  it('accepts a set that sums exactly to the source row', () => {
    const lines: AllocationLineInput[] = [
      { amountCents: 260_000, treatment: 'rent_income' },
      { amountCents: 34_000, treatment: 'refundable_deposit' },
    ]
    expect(validateAllocationSet(receipt, lines)).toEqual({ ok: true, differenceCents: 0, errors: [] })
  })

  it('rejects a set that is off by even one cent', () => {
    const lines: AllocationLineInput[] = [
      { amountCents: 260_000, treatment: 'rent_income' },
      { amountCents: 33_999, treatment: 'refundable_deposit' },
    ]
    const result = validateAllocationSet(receipt, lines)
    expect(result.ok).toBe(false)
    expect(result.differenceCents).toBe(1)
  })

  it('closes a remainder with an explicit unresolved line', () => {
    const lines: AllocationLineInput[] = [{ amountCents: 260_000, treatment: 'rent_income' }]
    const remainder = unresolvedLineFor(receipt, lines)
    expect(remainder).toEqual({ amountCents: 34_000, treatment: 'unresolved' })
    expect(validateAllocationSet(receipt, [...lines, remainder!]).ok).toBe(true)
  })
})

describe('allocationEffects — Rule 2', () => {
  it('splits a mixed receipt into rent income and a tenant deposit balance', () => {
    const effects = allocationEffects([
      { amountCents: 260_000, treatment: 'rent_income', workspaceId: 'prop-a' },
      { amountCents: 34_000, treatment: 'refundable_deposit', workspaceId: 'prop-a', depositRef: 'dep-1' },
    ])
    expect(effects.rentIncomeCents).toBe(260_000)
    expect(effects.refundableDepositCents).toBe(34_000)
    expect(effects.propertyTotals).toEqual([
      { workspaceId: 'prop-a', rentIncomeCents: 260_000, expenseCents: 0, refundableDepositCents: 34_000 },
    ])
    expect(effects.depositBalances).toEqual([{ depositRef: 'dep-1', deltaCents: 34_000 }])
  })

  it('updates rent income and the deposit balance together when rent moves out of a deposit', () => {
    const allDeposit = allocationEffects([
      { amountCents: 294_000, treatment: 'refundable_deposit', depositRef: 'dep-1' },
    ])
    const movedToRent = allocationEffects([
      { amountCents: 260_000, treatment: 'rent_income' },
      { amountCents: 34_000, treatment: 'refundable_deposit', depositRef: 'dep-1' },
    ])
    expect(allDeposit.rentIncomeCents).toBe(0)
    expect(allDeposit.refundableDepositCents).toBe(294_000)
    expect(movedToRent.rentIncomeCents).toBe(260_000)
    expect(movedToRent.refundableDepositCents).toBe(34_000)
    expect(movedToRent.depositBalances).toEqual([{ depositRef: 'dep-1', deltaCents: 34_000 }])
  })
})
