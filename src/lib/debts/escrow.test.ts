import { describe, expect, it } from 'vitest'
import {
  assertEscrowAmount,
  compareEscrowAnchors,
  escrowBalanceAt,
  escrowBalancesAt,
  escrowDisbursementsInWindow,
  escrowRollforward,
  escrowSignedCents,
  latestEscrowAnchorComparison,
  scheduleELineForEscrowDisbursement,
  type EscrowBalanceAnchorInput,
  type EscrowEntryInput,
} from './escrow'

const entry = (overrides: Partial<EscrowEntryInput> & Pick<EscrowEntryInput, 'id' | 'date' | 'kind' | 'amountCents'>): EscrowEntryInput => ({
  debtId: 'debt-1',
  workspaceId: 'ws-1',
  ...overrides,
})

describe('escrowSignedCents / assertEscrowAmount', () => {
  it('signs increases positive and decreases negative; ADJUSTMENT is already signed', () => {
    expect(escrowSignedCents(entry({ id: 'a', date: '2026-01-01', kind: 'OPENING_BALANCE', amountCents: 500 }))).toBe(500)
    expect(escrowSignedCents(entry({ id: 'b', date: '2026-01-01', kind: 'CONTRIBUTION', amountCents: 700 }))).toBe(700)
    expect(escrowSignedCents(entry({ id: 'c', date: '2026-01-01', kind: 'TAX_DISBURSEMENT', amountCents: 300 }))).toBe(-300)
    expect(escrowSignedCents(entry({ id: 'd', date: '2026-01-01', kind: 'REFUND', amountCents: 200 }))).toBe(-200)
    expect(escrowSignedCents(entry({ id: 'e', date: '2026-01-01', kind: 'ADJUSTMENT', amountCents: -50 }))).toBe(-50)
    expect(escrowSignedCents(entry({ id: 'f', date: '2026-01-01', kind: 'ADJUSTMENT', amountCents: 80 }))).toBe(80)
  })

  it('refuses non-positive magnitudes and zero adjustments', () => {
    expect(() => assertEscrowAmount('CONTRIBUTION', 0)).toThrow(/must be positive/)
    expect(() => assertEscrowAmount('TAX_DISBURSEMENT', -100)).toThrow(/must be positive/)
    expect(() => assertEscrowAmount('ADJUSTMENT', 0)).toThrow(/non-zero/)
    expect(() => assertEscrowAmount('ADJUSTMENT', -100)).not.toThrow()
  })
})

describe('balances and windows', () => {
  const entries: EscrowEntryInput[] = [
    entry({ id: 'open', date: '2025-12-31', kind: 'OPENING_BALANCE', amountCents: 1_000 }),
    entry({ id: 'c1', date: '2026-01-15', kind: 'CONTRIBUTION', amountCents: 200 }),
    entry({ id: 'tax', date: '2026-04-01', kind: 'TAX_DISBURSEMENT', amountCents: 600 }),
    entry({ id: 'ins', date: '2026-06-01', kind: 'INSURANCE_DISBURSEMENT', amountCents: 300 }),
    entry({ id: 'other-debt', debtId: 'debt-2', date: '2026-02-01', kind: 'CONTRIBUTION', amountCents: 50 }),
    entry({ id: 'future', date: '2027-01-01', kind: 'CONTRIBUTION', amountCents: 999 }),
  ]

  it('escrowBalanceAt sums signed entries up to the date, optionally per debt', () => {
    expect(escrowBalanceAt(entries, '2025-12-31')).toBe(1_000)
    expect(escrowBalanceAt(entries, '2026-12-31', 'debt-1')).toBe(300)
    expect(escrowBalanceAt(entries, '2026-12-31')).toBe(350)
    expect(escrowBalancesAt(entries, '2026-12-31')).toEqual(new Map([['debt-1', 300], ['debt-2', 50]]))
  })

  it('disbursement window excludes the opening boundary and non-disbursements', () => {
    const window = escrowDisbursementsInWindow(entries, '2025-12-31', '2026-12-31')
    expect(window.totalCents).toBe(900)
    expect(window.byKind.TAX_DISBURSEMENT).toBe(600)
    expect(window.byKind.INSURANCE_DISBURSEMENT).toBe(300)
    expect(window.byKind.PMI_DISBURSEMENT).toBe(0)
    expect(escrowDisbursementsInWindow(entries, '2026-04-01', '2026-12-31').totalCents).toBe(300)
  })
})

describe('escrowRollforward', () => {
  it('opening + increases − disbursements − refunds ± adjustments = closing', () => {
    const entries: EscrowEntryInput[] = [
      entry({ id: 'open', date: '2025-06-01', kind: 'OPENING_BALANCE', amountCents: 1_000 }),
      entry({ id: 'init', date: '2026-01-05', kind: 'INITIAL_FUNDING', amountCents: 500 }),
      entry({ id: 'c1', date: '2026-02-01', kind: 'CONTRIBUTION', amountCents: 200 }),
      entry({ id: 'tax', date: '2026-05-01', kind: 'TAX_DISBURSEMENT', amountCents: 700 }),
      entry({ id: 'ref', date: '2026-09-01', kind: 'REFUND', amountCents: 100 }),
      entry({ id: 'adj', date: '2026-11-01', kind: 'ADJUSTMENT', amountCents: -50 }),
      entry({ id: 'other-debt', debtId: 'debt-2', date: '2026-03-01', kind: 'CONTRIBUTION', amountCents: 777 }),
    ]
    const roll = escrowRollforward(entries, 'debt-1', 2026)
    expect(roll).toMatchObject({
      openingCents: 1_000,
      increasesCents: 700,
      disbursementsCents: 700,
      refundsCents: 100,
      adjustmentsCents: -50,
      closingCents: 850,
      negativeClosing: false,
    })
    expect(roll.openingCents + roll.increasesCents - roll.disbursementsCents - roll.refundsCents + roll.adjustmentsCents)
      .toBe(roll.closingCents)
  })

  it('flags a negative closing balance', () => {
    const entries = [entry({ id: 'tax', date: '2026-05-01', kind: 'TAX_DISBURSEMENT', amountCents: 700 })]
    const roll = escrowRollforward(entries, 'debt-1', 2026)
    expect(roll.closingCents).toBe(-700)
    expect(roll.negativeClosing).toBe(true)
  })
})

describe('compareEscrowAnchors (ES-R4)', () => {
  const entries: EscrowEntryInput[] = [
    entry({ id: 'open', date: '2025-12-31', kind: 'OPENING_BALANCE', amountCents: 1_000 }),
    entry({ id: 'c1', date: '2026-02-01', kind: 'CONTRIBUTION', amountCents: 200 }),
    entry({ id: 'tax', date: '2026-04-01', kind: 'TAX_DISBURSEMENT', amountCents: 600 }),
    entry({ id: 'later', date: '2026-09-01', kind: 'CONTRIBUTION', amountCents: 999 }),
    entry({ id: 'other-debt', debtId: 'debt-2', date: '2026-01-01', kind: 'CONTRIBUTION', amountCents: 777 }),
  ]
  const anchor = (overrides: Partial<EscrowBalanceAnchorInput> & Pick<EscrowBalanceAnchorInput, 'id' | 'date' | 'balanceCents'>): EscrowBalanceAnchorInput => ({
    debtId: 'debt-1',
    ...overrides,
  })

  it('ties when the ledger balance at the anchor date equals the servicer balance', () => {
    // At 2026-04-01 the ledger holds 1_000 + 200 − 600 = 600; the September
    // contribution must not leak into the anchor-date computation.
    const [comparison] = compareEscrowAnchors(entries, [anchor({ id: 'a1', date: '2026-04-01', balanceCents: 600 })])
    expect(comparison).toMatchObject({
      anchorId: 'a1', debtId: 'debt-1', date: '2026-04-01',
      servicerBalanceCents: 600, computedBalanceCents: 600, mismatchCents: 0, matches: true,
    })
  })

  it('reports a signed mismatch (computed − servicer) without hiding it', () => {
    const [short] = compareEscrowAnchors(entries, [anchor({ id: 'a1', date: '2026-04-01', balanceCents: 650 })])
    expect(short).toMatchObject({ computedBalanceCents: 600, mismatchCents: -50, matches: false })
    const [over] = compareEscrowAnchors(entries, [anchor({ id: 'a2', date: '2026-04-01', balanceCents: 500 })])
    expect(over.mismatchCents).toBe(100)
  })

  it('filters by debt and as-of, sorts by date, and latest picks the newest anchor ≤ as-of', () => {
    const anchors = [
      anchor({ id: 'a-late', date: '2026-12-31', balanceCents: 1_599 }),
      anchor({ id: 'a-early', date: '2026-04-01', balanceCents: 600 }),
      anchor({ id: 'a-other', debtId: 'debt-2', date: '2026-06-01', balanceCents: 777 }),
    ]
    expect(compareEscrowAnchors(entries, anchors, 'debt-1', '2026-06-30').map(c => c.anchorId)).toEqual(['a-early'])
    expect(latestEscrowAnchorComparison(entries, anchors, 'debt-1', '2026-06-30')?.anchorId).toBe('a-early')
    expect(latestEscrowAnchorComparison(entries, anchors, 'debt-1', '2026-12-31')).toMatchObject({
      anchorId: 'a-late', computedBalanceCents: 1_599, matches: true,
    })
    expect(latestEscrowAnchorComparison(entries, anchors, 'debt-9', '2026-12-31')).toBeNull()
    expect(latestEscrowAnchorComparison(entries, [], 'debt-1', '2026-12-31')).toBeNull()
  })
})

describe('Schedule E mapping', () => {
  it('tax → Line 16, insurance/PMI → Line 9, HOA/other → Line 19', () => {
    expect(scheduleELineForEscrowDisbursement('TAX_DISBURSEMENT')).toBe('LINE_16_TAXES')
    expect(scheduleELineForEscrowDisbursement('INSURANCE_DISBURSEMENT')).toBe('LINE_9_INSURANCE')
    expect(scheduleELineForEscrowDisbursement('PMI_DISBURSEMENT')).toBe('LINE_9_INSURANCE')
    expect(scheduleELineForEscrowDisbursement('HOA_DISBURSEMENT')).toBe('LINE_19_OTHER')
    expect(scheduleELineForEscrowDisbursement('OTHER_DISBURSEMENT')).toBe('LINE_19_OTHER')
  })
})
