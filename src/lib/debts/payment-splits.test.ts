import { describe, expect, it } from 'vitest'
import {
  monthlyInterestCents,
  previewDebtPaymentSplits,
  rateMilliPctFromPct,
  type DebtPaymentInput,
} from './payment-splits'

const pay = (id: string, date: string, amountCents: number): DebtPaymentInput => ({
  transactionId: id,
  date,
  amountCents,
})

describe('rateMilliPctFromPct (§3.10.4)', () => {
  it('converts Decimal(6,3) percentages exactly', () => {
    expect(rateMilliPctFromPct('6.125')).toBe(6125)
    expect(rateMilliPctFromPct(6)).toBe(6000)
    expect(rateMilliPctFromPct('0')).toBe(0)
  })

  it('refuses finer precision or negative rates instead of rounding', () => {
    expect(() => rateMilliPctFromPct('6.1255')).toThrow()
    expect(() => rateMilliPctFromPct('-1')).toThrow()
  })
})

describe('monthlyInterestCents (§3.10.4)', () => {
  it('is roundHalfUp(balance × rateMilliPct / 1,200,000) in BigInt', () => {
    expect(monthlyInterestCents(12_000_000, 6125)).toBe(61_250) // $120k at 6.125% → $612.50
    expect(monthlyInterestCents(12_000, 1250)).toBe(13) // 12.5 rounds half-up to 13
    expect(monthlyInterestCents(100_000, 6125)).toBe(510) // 510.416… → 510
    expect(monthlyInterestCents(12_000_000, 0)).toBe(0)
  })
})

describe('anchored window (§3.10.2/4)', () => {
  it('splits principal/interest exactly when raw shares already sum to I', () => {
    const preview = previewDebtPaymentSplits({
      scheduledPaymentCents: 100_000,
      rateMilliPct: 6125,
      anchors: [
        { date: '2026-01-01', balanceCents: 12_000_000 },
        { date: '2026-04-01', balanceCents: 11_883_155 },
      ],
      payments: [
        pay('p1', '2026-01-15', -100_000),
        pay('p2', '2026-02-15', -100_000),
        pay('p3', '2026-03-15', -100_000),
      ],
    })
    expect(preview.mode).toBe('ANCHORED')
    expect(preview.window).toMatchObject({ principalCents: 116_845, paymentsCents: 300_000, interestCents: 183_155 })
    expect(preview.payments.map((p) => p.interestCents)).toEqual([61_250, 61_052, 60_853])
    expect(preview.payments.map((p) => p.principalCents)).toEqual([38_750, 38_948, 39_147])
    expect(preview.totals).toEqual({ principalCents: 116_845, interestCents: 183_155, escrowCents: 0, paymentsCents: 300_000 })
    // Proposed lines sum to each parent payment exactly.
    for (const payment of preview.payments) {
      const lineSum = preview.lines
        .filter((l) => l.transactionId === payment.transactionId)
        .reduce((sum, l) => sum + l.amountCents, 0)
      expect(lineSum).toBe(payment.amountCents)
    }
  })

  it('scales shares to I by largest remainder when anchors imply different interest', () => {
    const preview = previewDebtPaymentSplits({
      scheduledPaymentCents: 60_000,
      rateMilliPct: 0,
      anchors: [
        { date: '2026-01-01', balanceCents: 1_000_000 },
        { date: '2026-03-01', balanceCents: 900_000 },
      ],
      payments: [pay('p1', '2026-01-15', -60_000), pay('p2', '2026-02-15', -60_000)],
    })
    // P = 100,000, S = 120,000, I = 20,000 — split evenly (zero raw shares fall
    // back to payment-magnitude weights).
    expect(preview.payments.map((p) => p.interestCents)).toEqual([10_000, 10_000])
    expect(preview.totals.interestCents).toBe(20_000)
  })

  it('omits zero interest lines when the window implies no interest', () => {
    const preview = previewDebtPaymentSplits({
      scheduledPaymentCents: 60_000,
      rateMilliPct: 0,
      anchors: [
        { date: '2026-01-01', balanceCents: 1_000_000 },
        { date: '2026-03-01', balanceCents: 880_000 },
      ],
      payments: [pay('p1', '2026-01-15', -60_000), pay('p2', '2026-02-15', -60_000)],
    })
    expect(preview.lines).toHaveLength(2)
    expect(preview.lines.every((l) => l.kind === 'PRINCIPAL')).toBe(true)
  })

  it('flags odd payments and counts their excess as principal by default', () => {
    const base = {
      scheduledPaymentCents: 100_000,
      rateMilliPct: 6125,
      anchors: [
        { date: '2026-01-01', balanceCents: 12_000_000 },
        { date: '2026-03-01', balanceCents: 11_800_000 },
      ],
      payments: [pay('p1', '2026-01-15', -100_000), pay('p2', '2026-02-15', -150_000)],
    }
    const withExcess = previewDebtPaymentSplits(base)
    const withoutExcess = previewDebtPaymentSplits({ ...base, excessAsPrincipal: false })
    expect(withExcess.payments[1].flags).toContain('EXTRA_OR_ODD_PAYMENT')
    expect(withExcess.payments[0].flags).not.toContain('EXTRA_OR_ODD_PAYMENT')
    expect(withExcess.payments[1].interestCents).toBeLessThan(withoutExcess.payments[1].interestCents)
    // Window identities hold in both modes.
    for (const preview of [withExcess, withoutExcess]) {
      expect(preview.totals).toEqual({ principalCents: 200_000, interestCents: 50_000, escrowCents: 0, paymentsCents: 250_000 })
    }
  })

  it('refuses windows whose anchors do not reconcile — invents no balance', () => {
    expect(() => previewDebtPaymentSplits({
      scheduledPaymentCents: 60_000,
      rateMilliPct: 6125,
      anchors: [
        { date: '2026-01-01', balanceCents: 1_000_000 },
        { date: '2026-03-01', balanceCents: 1_100_000 },
      ],
      payments: [pay('p1', '2026-01-15', -60_000)],
    })).toThrow(/does not reconcile/)
  })
})

describe('year-end true-up (§3.10.5)', () => {
  it('proposes the 1098 difference on the last (December) payment', () => {
    const preview = previewDebtPaymentSplits({
      scheduledPaymentCents: 100_000,
      rateMilliPct: 6125,
      anchors: [
        { date: '2026-01-01', balanceCents: 12_000_000 },
        { date: '2027-01-01', balanceCents: 11_922_302 },
      ],
      payments: [pay('jan', '2026-01-15', -100_000), pay('dec', '2026-12-15', -100_000)],
      interest1098Cents: 122_802, // window interest 122,302 + $5.00
    })
    expect(preview.trueUp).toEqual({
      interest1098Cents: 122_802,
      adjustmentCents: 500,
      appliedToTransactionId: 'dec',
    })
    const dec = preview.payments.find((p) => p.transactionId === 'dec')!
    expect(dec.interestCents).toBe(61_552)
    expect(dec.principalCents).toBe(38_448)
    expect(dec.flags).toContain('YEAR_END_TRUE_UP')
    expect(preview.totals.interestCents).toBe(122_802)
  })
})

describe('fixed splits (§3.10.2)', () => {
  it('allows complete owner-entered splits with no bracketing anchors', () => {
    const preview = previewDebtPaymentSplits({
      scheduledPaymentCents: 100_000,
      rateMilliPct: 6125,
      anchors: [],
      payments: [pay('p1', '2026-01-15', -100_000)],
      fixedSplits: [{ transactionId: 'p1', principalCents: 90_000, interestCents: 10_000 }],
    })
    expect(preview.mode).toBe('FIXED')
    expect(preview.window).toBeNull()
    expect(preview.lines).toEqual([
      { transactionId: 'p1', kind: 'PRINCIPAL', amountCents: -90_000 },
      { transactionId: 'p1', kind: 'INTEREST', amountCents: -10_000 },
    ])
    expect(preview.payments[0].flags).toContain('FIXED_OWNER_ENTERED')
  })

  it('refuses missing anchors without fixed splits, and fixed splits that do not sum to the payment', () => {
    expect(() => previewDebtPaymentSplits({
      scheduledPaymentCents: 100_000,
      rateMilliPct: 6125,
      anchors: [],
      payments: [pay('p1', '2026-01-15', -100_000)],
    })).toThrow(/anchors or complete owner-entered/)

    expect(() => previewDebtPaymentSplits({
      scheduledPaymentCents: 100_000,
      rateMilliPct: 6125,
      anchors: [],
      payments: [pay('p1', '2026-01-15', -100_000)],
      fixedSplits: [{ transactionId: 'p1', principalCents: 90_000, interestCents: 9_999 }],
    })).toThrow(/sum to the payment amount exactly/)
  })

describe('PITI escrow carve-out (R3, SDD §4.4)', () => {
  const piti = {
    scheduledPaymentCents: 100_000,
    rateMilliPct: 0,
    anchors: [
      { date: '2026-01-01', balanceCents: 1_000_000 },
      { date: '2026-04-01', balanceCents: 900_000 },
    ],
    payments: [
      pay('p1', '2026-01-15', -100_000),
      pay('p2', '2026-02-15', -100_000),
      pay('p3', '2026-03-15', -100_000),
    ],
    escrow: { mode: 'FIXED_MONTHLY' as const, scheduledEscrowCents: 20_000 },
  }

  it('carves escrow first, then anchors P on the P&I remainder: P + I + E === payment', () => {
    const preview = previewDebtPaymentSplits(piti)
    // S_pi = 3 × 80,000 = 240,000; P = 100,000; I = 140,000; E = 60,000.
    expect(preview.window).toMatchObject({
      principalCents: 100_000, paymentsCents: 300_000, interestCents: 140_000, escrowCents: 60_000,
    })
    expect(preview.totals).toEqual({
      principalCents: 100_000, interestCents: 140_000, escrowCents: 60_000, paymentsCents: 300_000,
    })
    for (const payment of preview.payments) {
      expect(payment.principalCents + payment.interestCents + payment.escrowCents).toBe(-payment.amountCents)
      expect(payment.escrowCents).toBe(20_000)
      const lineSum = preview.lines
        .filter((l) => l.transactionId === payment.transactionId)
        .reduce((sum, l) => sum + l.amountCents, 0)
      expect(lineSum).toBe(payment.amountCents)
    }
    expect(preview.lines.filter((l) => l.kind === 'ESCROW')).toHaveLength(3)
    expect(preview.lines.filter((l) => l.kind === 'ESCROW').every((l) => l.amountCents === -20_000)).toBe(true)
  })

  it('true-up touches interest/principal only — escrow is untouched', () => {
    const preview = previewDebtPaymentSplits({ ...piti, interest1098Cents: 140_500 })
    const last = preview.payments.at(-1)!
    expect(preview.trueUp).toMatchObject({ adjustmentCents: 500, appliedToTransactionId: 'p3' })
    expect(last.escrowCents).toBe(20_000)
    expect(last.principalCents + last.interestCents + last.escrowCents).toBe(100_000)
    expect(preview.totals.interestCents).toBe(140_500)
    expect(preview.totals.escrowCents).toBe(60_000)
  })

  it('flags ESCROW_OR_PAYMENT_CHANGE on an unexplained amount change, silenced by an override', () => {
    const changed = {
      ...piti,
      anchors: [
        { date: '2026-01-01', balanceCents: 1_000_000 },
        { date: '2026-03-01', balanceCents: 900_000 },
      ],
      payments: [pay('p1', '2026-01-15', -100_000), pay('p2', '2026-02-15', -110_000)],
    }
    const unexplained = previewDebtPaymentSplits(changed)
    expect(unexplained.payments[1].flags).toContain('ESCROW_OR_PAYMENT_CHANGE')
    expect(unexplained.payments[1].flags).not.toContain('EXTRA_OR_ODD_PAYMENT')
    expect(unexplained.payments[0].flags).not.toContain('ESCROW_OR_PAYMENT_CHANGE')

    const explained = previewDebtPaymentSplits({
      ...changed,
      escrow: { mode: 'PER_PAYMENT_OVERRIDE' as const, scheduledEscrowCents: 20_000, overridesByTransactionId: { p2: 30_000 } },
    })
    expect(explained.payments[1].flags).not.toContain('ESCROW_OR_PAYMENT_CHANGE')
    expect(explained.payments[1].escrowCents).toBe(30_000)
    expect(explained.payments[1].principalCents + explained.payments[1].interestCents).toBe(80_000)
  })

  it('refuses escrow >= payment and negative scheduled escrow', () => {
    expect(() => previewDebtPaymentSplits({
      ...piti, escrow: { mode: 'FIXED_MONTHLY', scheduledEscrowCents: 100_000 },
    })).toThrow(/less than the payment amount/)
    expect(() => previewDebtPaymentSplits({
      ...piti, escrow: { mode: 'FIXED_MONTHLY', scheduledEscrowCents: -1 },
    })).toThrow(/scheduled escrow must be >= 0/)
  })

  it('fixed splits carry escrow only with an escrow mode configured', () => {
    const base = {
      scheduledPaymentCents: 100_000,
      rateMilliPct: 6125,
      anchors: [] as { date: string; balanceCents: number }[],
      payments: [pay('p1', '2026-01-15', -100_000)],
      fixedSplits: [{ transactionId: 'p1', principalCents: 60_000, interestCents: 20_000, escrowCents: 20_000 }],
    }
    const preview = previewDebtPaymentSplits({
      ...base,
      escrow: { mode: 'FIXED_MONTHLY', scheduledEscrowCents: 20_000 },
    })
    expect(preview.lines).toEqual([
      { transactionId: 'p1', kind: 'PRINCIPAL', amountCents: -60_000 },
      { transactionId: 'p1', kind: 'INTEREST', amountCents: -20_000 },
      { transactionId: 'p1', kind: 'ESCROW', amountCents: -20_000 },
    ])
    expect(() => previewDebtPaymentSplits(base)).toThrow(/no escrow mode is configured/)
  })
  })

  it('refuses non-outflow payments', () => {
    expect(() => previewDebtPaymentSplits({
      scheduledPaymentCents: 100_000,
      rateMilliPct: 6125,
      anchors: [],
      payments: [pay('p1', '2026-01-15', 100_000)],
      fixedSplits: [{ transactionId: 'p1', principalCents: 0, interestCents: 100_000 }],
    })).toThrow(/not an outflow/)
  })
})
