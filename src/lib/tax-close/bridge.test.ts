import { describe, expect, it } from 'vitest'
import { BridgeLineInput, buildBridge, classifyBridgeLine } from './bridge'

const lines: BridgeLineInput[] = [
  { transactionId: 'purchase', amountCents: -20_000, treatment: 'expense' },
  { transactionId: 'settlement', amountCents: 20_000, treatment: 'excluded', isMatchedSettlement: true },
  { transactionId: 'rent', amountCents: 50_000, treatment: 'rent_income' },
  { transactionId: 'deposit', amountCents: 34_000, treatment: 'refundable_deposit' },
  { transactionId: 'unknown', amountCents: -5_000, treatment: 'unresolved' },
]

describe('classifyBridgeLine — Rule 3', () => {
  it('places a matched card settlement in excluded and the purchase in candidate', () => {
    expect(classifyBridgeLine({ transactionId: 'purchase', amountCents: -20_000, treatment: 'expense' })).toBe('candidate')
    expect(classifyBridgeLine({ transactionId: 'settlement', amountCents: 20_000, treatment: 'excluded', isMatchedSettlement: true })).toBe('excluded')
    expect(classifyBridgeLine({ transactionId: 'deposit', amountCents: 34_000, treatment: 'refundable_deposit' })).toBe('excluded')
    expect(classifyBridgeLine({ transactionId: 'unknown', amountCents: -5_000, treatment: 'unresolved' })).toBe('unresolved')
  })
})

describe('buildBridge — Rule 3', () => {
  it('ties every dollar once, keeps the settlement out of candidate tax lines', () => {
    const bridge = buildBridge(lines)
    expect(bridge.ties).toBe(true)
    expect(bridge.candidateIncomeCents).toBe(50_000)
    expect(bridge.candidateExpenseCents).toBe(20_000)
    expect(bridge.buckets.candidate).toMatchObject({ inflowCents: 50_000, outflowCents: 20_000, netCents: 30_000, count: 2 })
    expect(bridge.buckets.excluded).toMatchObject({ inflowCents: 54_000, outflowCents: 0, netCents: 54_000, count: 2 })
    expect(bridge.buckets.unresolved).toMatchObject({ netCents: -5_000, count: 1 })
    // settling the card never creates a second deduction: candidate expense stays 20,000
    expect(bridge.candidateExpenseCents).not.toBe(0)
  })

  it('keeps unresolved amounts visible and out of the candidate tax lines', () => {
    const bridge = buildBridge(lines)
    expect(bridge.unresolvedNetCents).toBe(-5_000)
    expect(bridge.buckets.candidate.netCents).toBe(30_000)
  })

  it('does not tie when the gross ledger disagrees with the expected net', () => {
    const bridge = buildBridge(lines, 0)
    expect(bridge.ties).toBe(false)
    expect(bridge.violations[0]).toMatch(/gross ledger does not match expected/)
  })
})
