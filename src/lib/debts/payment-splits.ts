/**
 * Debt payment splits — pure preview math (SDD §3.10, gate 1).
 *
 * Statement-driven and integer-cent; it never invents a balance. Between
 * consecutive lender-statement anchors a₁ < a₂, principal paid is
 * `P = B(a₁) − B(a₂)` and, with matched payments summing to `S`, interest
 * and fees are `I = S − P`. Per-payment interest shares come from the
 * declining balance at `rateMilliPct` (BigInt, round half-up), scaled so the
 * window's interest equals `I` exactly (largest remainder). Without two
 * bracketing anchors only complete owner-entered fixed splits are allowed.
 * A year-end 1098 true-up proposes the difference on the last (December)
 * payment of the year. Output lines are proposals for browser approval —
 * this module writes nothing.
 */
import { money } from '@/lib/money'
import { assertCents, type Cents } from '@/lib/tax-close/types'

export class DebtPaymentSplitError extends Error {}

export type DebtPaymentFlag = 'EXTRA_OR_ODD_PAYMENT' | 'YEAR_END_TRUE_UP' | 'FIXED_OWNER_ENTERED'

export type DebtPaymentInput = {
  transactionId: string
  /** UTC calendar day, `YYYY-MM-DD`. */
  date: string
  /** Signed cents; matched debt payments are outflows (negative). */
  amountCents: Cents
}

export type DebtBalanceAnchorInput = {
  date: string
  /** Balance owed at the anchor, positive magnitude cents. */
  balanceCents: Cents
}

export type FixedPaymentSplitInput = {
  transactionId: string
  principalCents: Cents
  interestCents: Cents
}

export type DebtPaymentSplitOptions = {
  /** Contractual monthly payment, positive magnitude cents. */
  scheduledPaymentCents: Cents
  /** Annual rate × 1000 (6.125% → 6125); see `rateMilliPctFromPct`. */
  rateMilliPct: number
  anchors: readonly DebtBalanceAnchorInput[]
  payments: readonly DebtPaymentInput[]
  /** Owner-entered fixed splits; required when no anchor pair brackets the payments. */
  fixedSplits?: readonly FixedPaymentSplitInput[]
  /** `Debt.interest1098` entry for the payments' year, when known. */
  interest1098Cents?: Cents | null
  /**
   * When an odd overpayment occurs, count its excess over the scheduled
   * payment entirely as principal (SDD §3.10.3). Default true; the owner
   * confirms in the approval UI either way.
   */
  excessAsPrincipal?: boolean
}

export type DebtPaymentSplitLine = {
  transactionId: string
  kind: 'PRINCIPAL' | 'INTEREST'
  /** Signed cents to store on the split line (outflows negative). */
  amountCents: Cents
}

export type DebtPaymentPreviewPayment = {
  transactionId: string
  date: string
  /** Signed outflow cents, as supplied. */
  amountCents: Cents
  /** Positive magnitudes; principal + interest always equals the payment. */
  principalCents: Cents
  interestCents: Cents
  flags: DebtPaymentFlag[]
}

export type DebtPaymentSplitPreview = {
  mode: 'ANCHORED' | 'FIXED'
  window: {
    anchorFromDate: string
    anchorToDate: string
    openingBalanceCents: Cents
    closingBalanceCents: Cents
    principalCents: Cents
    paymentsCents: Cents
    interestCents: Cents
  } | null
  payments: DebtPaymentPreviewPayment[]
  /** Proposed split lines (zero lines omitted); PRINCIPAL carries the debtId. */
  lines: DebtPaymentSplitLine[]
  trueUp: {
    interest1098Cents: Cents
    adjustmentCents: Cents
    appliedToTransactionId: string
  } | null
  totals: { principalCents: Cents; interestCents: Cents; paymentsCents: Cents }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function assertValidDate(date: string, label: string): void {
  if (!DATE_RE.test(date)) throw new DebtPaymentSplitError(`${label} must be YYYY-MM-DD, got ${date}`)
  const parsed = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new DebtPaymentSplitError(`${label} is not a real calendar date: ${date}`)
  }
}

/** Round-half-up integer division in BigInt (symmetric for negatives). */
function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  const two = BigInt(2)
  const negative = numerator < BigInt(0)
  const absolute = negative ? -numerator : numerator
  const quotient = (two * absolute + denominator) / (two * denominator)
  return negative ? -quotient : quotient
}

/**
 * Convert a `Decimal(6,3)` percentage (e.g. 6.125) to milli-percent (6125).
 * Exact for at most 3 decimal places; anything finer is refused, never rounded.
 */
export function rateMilliPctFromPct(pct: string | number): number {
  const milli = money(pct).times(1000)
  if (milli.lessThan(0) || milli.greaterThan(999_999) || !milli.isInteger()) {
    throw new DebtPaymentSplitError(`interest rate must be 0–999.999 with at most 3 decimals, got ${pct}`)
  }
  return milli.toNumber()
}

/** One month of interest on a declining balance: roundHalfUp(B × rate / 1,200,000). */
export function monthlyInterestCents(balanceCents: Cents, rateMilliPct: number): Cents {
  assertCents(balanceCents, 'balance')
  if (!Number.isSafeInteger(rateMilliPct) || rateMilliPct < 0) {
    throw new DebtPaymentSplitError(`rateMilliPct must be a non-negative integer, got ${rateMilliPct}`)
  }
  const interest = divRoundHalfUp(BigInt(balanceCents) * BigInt(rateMilliPct), BigInt(1_200_000))
  const asNumber = Number(interest)
  if (!Number.isSafeInteger(asNumber)) throw new DebtPaymentSplitError('monthly interest exceeds safe integer cents')
  return asNumber
}

/** Split `total` across weights by largest remainder; ties favor later entries. */
function apportion(total: Cents, weights: readonly Cents[]): Cents[] {
  if (total === 0) return weights.map(() => 0)
  const totalWeight = weights.reduce<bigint>((sum, w) => sum + BigInt(w), BigInt(0))
  if (totalWeight <= BigInt(0)) throw new DebtPaymentSplitError('cannot distribute interest: total weight is zero')
  const totalBig = BigInt(total)
  const floors = weights.map((w) => (BigInt(w) * totalBig) / totalWeight)
  const remainders = weights.map((w, i) => BigInt(w) * totalBig - floors[i] * totalWeight)
  const result = floors.map((f) => Number(f))
  let leftover = total - result.reduce((sum, v) => sum + v, 0)
  const order = weights
    .map((_, i) => i)
    .sort((a, b) => (remainders[a] === remainders[b] ? b - a : remainders[a] > remainders[b] ? -1 : 1))
  for (const index of order) {
    if (leftover <= 0) break
    result[index] += 1
    leftover -= 1
  }
  return result
}

type PreparedPayment = {
  transactionId: string
  date: string
  amountCents: Cents
  magnitudeCents: Cents
  odd: boolean
}

function preparePayments(payments: readonly DebtPaymentInput[], scheduledPaymentCents: Cents): PreparedPayment[] {
  if (payments.length === 0) throw new DebtPaymentSplitError('at least one matched payment is required')
  const seen = new Set<string>()
  const prepared = payments.map((payment) => {
    assertValidDate(payment.date, `payment ${payment.transactionId} date`)
    assertCents(payment.amountCents, `payment ${payment.transactionId} amount`)
    if (payment.amountCents >= 0) {
      throw new DebtPaymentSplitError(`payment ${payment.transactionId} is not an outflow; debt payments must be negative`)
    }
    if (seen.has(payment.transactionId)) {
      throw new DebtPaymentSplitError(`duplicate payment ${payment.transactionId}`)
    }
    seen.add(payment.transactionId)
    const magnitudeCents = -payment.amountCents
    return {
      transactionId: payment.transactionId,
      date: payment.date,
      amountCents: payment.amountCents,
      magnitudeCents,
      odd: Math.abs(magnitudeCents - scheduledPaymentCents) > 100,
    }
  })
  return prepared.sort((a, b) => a.date.localeCompare(b.date) || a.transactionId.localeCompare(b.transactionId))
}

function prepareAnchors(anchors: readonly DebtBalanceAnchorInput[]): DebtBalanceAnchorInput[] {
  const seen = new Set<string>()
  const prepared = anchors.map((anchor) => {
    assertValidDate(anchor.date, 'anchor date')
    assertCents(anchor.balanceCents, 'anchor balance')
    if (anchor.balanceCents < 0) throw new DebtPaymentSplitError(`anchor balance must be >= 0 on ${anchor.date}`)
    if (seen.has(anchor.date)) throw new DebtPaymentSplitError(`duplicate anchor date ${anchor.date}`)
    seen.add(anchor.date)
    return { date: anchor.date, balanceCents: anchor.balanceCents }
  })
  return prepared.sort((a, b) => a.date.localeCompare(b.date))
}

/** Consecutive anchor pair with `from < payment.date <= to` for every payment. */
function bracketingPair(
  anchors: DebtBalanceAnchorInput[],
  payments: PreparedPayment[],
): { from: DebtBalanceAnchorInput; to: DebtBalanceAnchorInput } | null {
  for (let i = 0; i + 1 < anchors.length; i++) {
    const from = anchors[i]
    const to = anchors[i + 1]
    if (payments.every((p) => p.date > from.date && p.date <= to.date)) return { from, to }
  }
  return null
}

function buildLines(payments: PreparedPayment[], principal: Cents[], interest: Cents[]): DebtPaymentSplitLine[] {
  const lines: DebtPaymentSplitLine[] = []
  payments.forEach((payment, i) => {
    if (principal[i] !== 0) {
      lines.push({ transactionId: payment.transactionId, kind: 'PRINCIPAL', amountCents: -principal[i] })
    }
    if (interest[i] !== 0) {
      lines.push({ transactionId: payment.transactionId, kind: 'INTEREST', amountCents: -interest[i] })
    }
  })
  return lines
}

/**
 * Preview statement-driven principal/interest splits for one anchor window
 * (or owner-entered fixed splits). Pure: the caller stores the proposal as a
 * batch intent for browser approval; nothing is written here.
 */
export function previewDebtPaymentSplits(options: DebtPaymentSplitOptions): DebtPaymentSplitPreview {
  assertCents(options.scheduledPaymentCents, 'scheduled payment')
  if (options.scheduledPaymentCents <= 0) throw new DebtPaymentSplitError('scheduled payment must be positive')
  const excessAsPrincipal = options.excessAsPrincipal ?? true
  const payments = preparePayments(options.payments, options.scheduledPaymentCents)
  const anchors = prepareAnchors(options.anchors)
  const pair = bracketingPair(anchors, payments)

  let mode: DebtPaymentSplitPreview['mode']
  let window: DebtPaymentSplitPreview['window'] = null
  let principal: Cents[]
  let interest: Cents[]

  if (pair) {
    mode = 'ANCHORED'
    const principalCents = pair.from.balanceCents - pair.to.balanceCents
    const paymentsCents = payments.reduce((sum, p) => sum + p.magnitudeCents, 0)
    const interestCents = paymentsCents - principalCents
    if (principalCents < 0) {
      throw new DebtPaymentSplitError(
        `balances increased in the window (${pair.from.date} → ${pair.to.date}); the window does not reconcile — use owner-entered fixed splits`,
      )
    }
    if (interestCents < 0) {
      throw new DebtPaymentSplitError(
        `principal exceeds the matched payments in the window (${pair.from.date} → ${pair.to.date}); the window does not reconcile — use owner-entered fixed splits`,
      )
    }
    window = {
      anchorFromDate: pair.from.date,
      anchorToDate: pair.to.date,
      openingBalanceCents: pair.from.balanceCents,
      closingBalanceCents: pair.to.balanceCents,
      principalCents,
      paymentsCents,
      interestCents,
    }

    // Declining-balance raw shares, simulated on preliminary principal.
    let balance = pair.from.balanceCents
    const baseShares = payments.map((payment) => {
      let share = monthlyInterestCents(balance, options.rateMilliPct)
      if (payment.odd && excessAsPrincipal && payment.magnitudeCents > options.scheduledPaymentCents) {
        // The excess over the scheduled payment is entirely principal; only
        // the scheduled-equivalent fraction of the share can be interest.
        const scaled = divRoundHalfUp(
          BigInt(share) * BigInt(options.scheduledPaymentCents),
          BigInt(payment.magnitudeCents),
        )
        share = Number(scaled)
      }
      if (share > payment.magnitudeCents) share = payment.magnitudeCents
      balance -= payment.magnitudeCents - share
      return share
    })

    const totalBase = baseShares.reduce((sum, v) => sum + v, 0)
    const weights = totalBase > 0 ? baseShares : payments.map((p) => p.magnitudeCents)
    interest = apportion(interestCents, weights)
    payments.forEach((payment, i) => {
      if (interest[i] > payment.magnitudeCents) {
        throw new DebtPaymentSplitError(
          `scaled interest exceeds payment ${payment.transactionId}; use owner-entered fixed splits`,
        )
      }
    })
    principal = payments.map((p, i) => p.magnitudeCents - interest[i])
  } else if (options.fixedSplits && options.fixedSplits.length > 0) {
    mode = 'FIXED'
    const byTransaction = new Map<string, FixedPaymentSplitInput>()
    for (const fixed of options.fixedSplits) {
      assertCents(fixed.principalCents, 'fixed principal')
      assertCents(fixed.interestCents, 'fixed interest')
      if (fixed.principalCents < 0 || fixed.interestCents < 0) {
        throw new DebtPaymentSplitError(`fixed split for ${fixed.transactionId} must be non-negative`)
      }
      if (byTransaction.has(fixed.transactionId)) {
        throw new DebtPaymentSplitError(`duplicate fixed split for ${fixed.transactionId}`)
      }
      byTransaction.set(fixed.transactionId, fixed)
    }
    principal = []
    interest = []
    for (const payment of payments) {
      const fixed = byTransaction.get(payment.transactionId)
      if (!fixed) throw new DebtPaymentSplitError(`missing owner-entered fixed split for payment ${payment.transactionId}`)
      if (fixed.principalCents + fixed.interestCents !== payment.magnitudeCents) {
        throw new DebtPaymentSplitError(
          `fixed split for ${payment.transactionId} must sum to the payment amount exactly`,
        )
      }
      principal.push(fixed.principalCents)
      interest.push(fixed.interestCents)
    }
    if (byTransaction.size !== payments.length) {
      throw new DebtPaymentSplitError('owner-entered fixed splits must cover exactly the matched payments')
    }
  } else {
    throw new DebtPaymentSplitError(
      'debt payment splits require two bracketing balance anchors or complete owner-entered fixed splits',
    )
  }

  const flags = payments.map((payment) => {
    const paymentFlags: DebtPaymentFlag[] = []
    if (payment.odd) paymentFlags.push('EXTRA_OR_ODD_PAYMENT')
    if (mode === 'FIXED') paymentFlags.push('FIXED_OWNER_ENTERED')
    return paymentFlags
  })

  // Year-end true-up: the year's interest lines must sum to the 1098 figure;
  // the difference is proposed on the last payment (December when present).
  let trueUp: DebtPaymentSplitPreview['trueUp'] = null
  if (options.interest1098Cents !== null && options.interest1098Cents !== undefined) {
    assertCents(options.interest1098Cents, 'interest1098')
    if (options.interest1098Cents < 0) throw new DebtPaymentSplitError('interest1098 must be >= 0')
    const adjustment = options.interest1098Cents - interest.reduce((sum, v) => sum + v, 0)
    const targetIndex = payments.length - 1
    if (interest[targetIndex] + adjustment < 0 || principal[targetIndex] - adjustment < 0) {
      throw new DebtPaymentSplitError(
        'the 1098 true-up would make the target payment negative; use owner-entered fixed splits',
      )
    }
    interest[targetIndex] += adjustment
    principal[targetIndex] -= adjustment
    flags[targetIndex].push('YEAR_END_TRUE_UP')
    trueUp = {
      interest1098Cents: options.interest1098Cents,
      adjustmentCents: adjustment,
      appliedToTransactionId: payments[targetIndex].transactionId,
    }
  }

  return {
    mode,
    window,
    payments: payments.map((payment, i) => ({
      transactionId: payment.transactionId,
      date: payment.date,
      amountCents: payment.amountCents,
      principalCents: principal[i],
      interestCents: interest[i],
      flags: flags[i],
    })),
    lines: buildLines(payments, principal, interest),
    trueUp,
    totals: {
      principalCents: principal.reduce((sum, v) => sum + v, 0),
      interestCents: interest.reduce((sum, v) => sum + v, 0),
      paymentsCents: payments.reduce((sum, p) => sum + p.magnitudeCents, 0),
    },
  }
}
