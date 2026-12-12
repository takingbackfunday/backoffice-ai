/**
 * PITI escrow reserve ledger — pure roll-forward math (SDD §4.4, R3).
 *
 * Sign convention: stored amounts are positive magnitudes and the sign is
 * derived from the entry kind — increases (`OPENING_BALANCE`,
 * `INITIAL_FUNDING`, `CONTRIBUTION`) are positive, decreases (the five
 * disbursements, `REFUND`) are negative. `ADJUSTMENT` is the one exception:
 * its stored amount is already signed (negative = decrease), because an
 * adjustment has no intrinsic direction.
 *
 * Contributions build the Escrow Reserve asset and never touch P&L;
 * disbursements are non-cash expenses in the year the servicer paid them.
 * Integer cents, `YYYY-MM-DD` day strings, no I/O.
 */
import { assertCents, type Cents } from '@/lib/tax-close/types'

export class EscrowError extends Error {}

export const ESCROW_ENTRY_KINDS = [
  'OPENING_BALANCE',
  'INITIAL_FUNDING',
  'CONTRIBUTION',
  'TAX_DISBURSEMENT',
  'INSURANCE_DISBURSEMENT',
  'PMI_DISBURSEMENT',
  'HOA_DISBURSEMENT',
  'OTHER_DISBURSEMENT',
  'REFUND',
  'ADJUSTMENT',
] as const
export type EscrowEntryKind = (typeof ESCROW_ENTRY_KINDS)[number]

export type EscrowDisbursementKind =
  | 'TAX_DISBURSEMENT'
  | 'INSURANCE_DISBURSEMENT'
  | 'PMI_DISBURSEMENT'
  | 'HOA_DISBURSEMENT'
  | 'OTHER_DISBURSEMENT'

export const ESCROW_DISBURSEMENT_KINDS: readonly EscrowDisbursementKind[] = [
  'TAX_DISBURSEMENT',
  'INSURANCE_DISBURSEMENT',
  'PMI_DISBURSEMENT',
  'HOA_DISBURSEMENT',
  'OTHER_DISBURSEMENT',
]

const INCREASE_KINDS: ReadonlySet<string> = new Set(['OPENING_BALANCE', 'INITIAL_FUNDING', 'CONTRIBUTION'])
const DECREASE_KINDS: ReadonlySet<string> = new Set([...ESCROW_DISBURSEMENT_KINDS, 'REFUND'])

export type EscrowEntryInput = {
  id: string
  debtId: string
  workspaceId: string | null
  /** UTC calendar day, `YYYY-MM-DD`. */
  date: string
  kind: EscrowEntryKind
  /** Positive magnitude; signed for ADJUSTMENT (negative = decrease). */
  amountCents: Cents
}

/** Validate a storable amount for a kind: magnitudes > 0, adjustments signed ≠ 0. */
export function assertEscrowAmount(kind: EscrowEntryKind, amountCents: Cents): void {
  assertCents(amountCents, 'escrow amount')
  if (!(ESCROW_ENTRY_KINDS as readonly string[]).includes(kind)) {
    throw new EscrowError(`unknown escrow entry kind: ${kind}`)
  }
  if (kind === 'ADJUSTMENT') {
    if (amountCents === 0) throw new EscrowError('an escrow adjustment must be non-zero')
  } else if (amountCents <= 0) {
    throw new EscrowError(`escrow ${kind} amount must be positive`)
  }
}

/** Signed contribution of one entry to the reserve balance. */
export function escrowSignedCents(entry: EscrowEntryInput): Cents {
  assertCents(entry.amountCents, 'escrow amount')
  if (entry.kind === 'ADJUSTMENT') return entry.amountCents
  if (INCREASE_KINDS.has(entry.kind)) return entry.amountCents
  if (DECREASE_KINDS.has(entry.kind)) return -entry.amountCents
  throw new EscrowError(`unknown escrow entry kind: ${entry.kind}`)
}

export function isEscrowDisbursement(kind: EscrowEntryKind): kind is EscrowDisbursementKind {
  return (ESCROW_DISBURSEMENT_KINDS as readonly string[]).includes(kind)
}

/** Reserve balance at `date` (entries with `date <= t`); optionally one debt only. */
export function escrowBalanceAt(entries: readonly EscrowEntryInput[], date: string, debtId?: string): Cents {
  let total = 0
  for (const entry of entries) {
    if (entry.date > date) continue
    if (debtId !== undefined && entry.debtId !== debtId) continue
    total += escrowSignedCents(entry)
  }
  return total
}

/** Per-debt reserve balances at `date` for debts with at least one entry ≤ date. */
export function escrowBalancesAt(entries: readonly EscrowEntryInput[], date: string): Map<string, Cents> {
  const balances = new Map<string, Cents>()
  for (const entry of entries) {
    if (entry.date > date) continue
    balances.set(entry.debtId, (balances.get(entry.debtId) ?? 0) + escrowSignedCents(entry))
  }
  return balances
}

export type EscrowDisbursementWindow = {
  /** Positive magnitude total over `(fromExclusive, toInclusive]`. */
  totalCents: Cents
  byKind: Record<EscrowDisbursementKind, Cents>
}

/** Servicer disbursement magnitudes in `(fromExclusive, toInclusive]`. */
export function escrowDisbursementsInWindow(
  entries: readonly EscrowEntryInput[],
  fromExclusive: string,
  toInclusive: string,
): EscrowDisbursementWindow {
  const byKind: Record<EscrowDisbursementKind, Cents> = {
    TAX_DISBURSEMENT: 0,
    INSURANCE_DISBURSEMENT: 0,
    PMI_DISBURSEMENT: 0,
    HOA_DISBURSEMENT: 0,
    OTHER_DISBURSEMENT: 0,
  }
  let totalCents = 0
  for (const entry of entries) {
    if (!isEscrowDisbursement(entry.kind)) continue
    if (entry.date <= fromExclusive || entry.date > toInclusive) continue
    assertCents(entry.amountCents, 'escrow disbursement amount')
    byKind[entry.kind] += entry.amountCents
    totalCents += entry.amountCents
  }
  return { totalCents, byKind }
}

export type EscrowRollforward = {
  taxYear: number
  openingCents: Cents
  /** OPENING_BALANCE is an opening-date fact; in-year increases are INITIAL_FUNDING + CONTRIBUTION. */
  increasesCents: Cents
  disbursementsCents: Cents
  disbursementsByKind: Record<EscrowDisbursementKind, Cents>
  refundsCents: Cents
  /** Signed (negative = decrease). */
  adjustmentsCents: Cents
  closingCents: Cents
  /** True when the closing reserve is negative — the ES-R4 warning case. */
  negativeClosing: boolean
  entryCount: number
}

/**
 * Calendar-year roll-forward for one debt:
 * `opening + increases − disbursements − refunds ± adjustments = closing`,
 * where opening is the signed balance at the prior Dec 31. An
 * `OPENING_BALANCE` entry dated in the prior year therefore lands in opening;
 * one dated inside the year counts as an increase (callers date it at period
 * start when recording a brought-forward balance).
 */
export function escrowRollforward(
  entries: readonly EscrowEntryInput[],
  debtId: string,
  taxYear: number,
): EscrowRollforward {
  const fromExclusive = `${taxYear - 1}-12-31`
  const toInclusive = `${taxYear}-12-31`
  const own = entries.filter(entry => entry.debtId === debtId)
  const openingCents = escrowBalanceAt(own, fromExclusive)
  const inYear = own.filter(entry => entry.date > fromExclusive && entry.date <= toInclusive)
  let increasesCents = 0
  let refundsCents = 0
  let adjustmentsCents = 0
  for (const entry of inYear) {
    if (INCREASE_KINDS.has(entry.kind)) increasesCents += entry.amountCents
    else if (entry.kind === 'REFUND') refundsCents += entry.amountCents
    else if (entry.kind === 'ADJUSTMENT') adjustmentsCents += entry.amountCents
  }
  const { totalCents: disbursementsCents, byKind: disbursementsByKind } =
    escrowDisbursementsInWindow(inYear, fromExclusive, toInclusive)
  const closingCents = openingCents + increasesCents - disbursementsCents - refundsCents + adjustmentsCents
  return {
    taxYear,
    openingCents,
    increasesCents,
    disbursementsCents,
    disbursementsByKind,
    refundsCents,
    adjustmentsCents,
    closingCents,
    negativeClosing: closingCents < 0,
    entryCount: inYear.length,
  }
}

/** Schedule E line a disbursement lands on (SDD §4.1/§4.4): PMI follows insurance. */
export function scheduleELineForEscrowDisbursement(kind: EscrowDisbursementKind): 'LINE_9_INSURANCE' | 'LINE_16_TAXES' | 'LINE_19_OTHER' {
  if (kind === 'TAX_DISBURSEMENT') return 'LINE_16_TAXES'
  if (kind === 'INSURANCE_DISBURSEMENT' || kind === 'PMI_DISBURSEMENT') return 'LINE_9_INSURANCE'
  return 'LINE_19_OTHER'
}

const DISBURSEMENT_LABELS: Record<EscrowDisbursementKind, string> = {
  TAX_DISBURSEMENT: 'Property taxes paid from escrow (non-cash)',
  INSURANCE_DISBURSEMENT: 'Insurance paid from escrow (non-cash)',
  PMI_DISBURSEMENT: 'Private mortgage insurance (escrow)',
  HOA_DISBURSEMENT: 'HOA paid from escrow (non-cash)',
  OTHER_DISBURSEMENT: 'Other escrow disbursement (non-cash)',
}

export function escrowDisbursementLabel(kind: EscrowDisbursementKind): string {
  return DISBURSEMENT_LABELS[kind]
}
