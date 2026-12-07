/**
 * Rule 2 — Allocate in integer cents.
 *
 * An active allocation set must sum to its source row in the same currency.
 * Any remainder is carried as an explicit `unresolved` line. For a mixed
 * receipt only the supported rent portion is rental income; the refundable
 * portion increases the tenant's deposit balance. The whole replacement set is
 * validated as a unit so it can be committed atomically.
 *
 * A split is never inferred from memo text alone — that is a process rule, and
 * this module deliberately exposes no `inferSplitFromMemo`.
 */

import { Cents, TaxCloseError, assertCents, sumCents } from './types'

export type AllocationTreatment =
  | 'rent_income'
  | 'refundable_deposit'
  | 'expense'
  | 'excluded'
  | 'unresolved'

export type AllocationLineInput = {
  id?: string | null
  amountCents: Cents
  treatment: AllocationTreatment
  workspaceId?: string | null
  filingOwner?: string | null
  tenantRef?: string | null
  depositRef?: string | null
  evidenceRef?: string | null
  /** The split line this portion allocates (Phase 2, SDD §3.9). */
  splitId?: string | null
}

export type AllocationSourceInput = {
  transactionId: string
  currency: string
  amountCents: Cents
}

export type AllocationValidation = {
  ok: boolean
  differenceCents: Cents
  errors: string[]
}

/**
 * Validate that an allocation set is a faithful split of its source row.
 * Returns the signed remainder instead of throwing, so callers can offer to
 * add an `unresolved` line rather than guess.
 */
export function validateAllocationSet(
  source: AllocationSourceInput,
  lines: AllocationLineInput[],
): AllocationValidation {
  const errors: string[] = []
  assertCents(source.amountCents, 'source amount')
  if (lines.length === 0) errors.push('allocation set must contain at least one line')
  for (const line of lines) assertCents(line.amountCents, 'allocation line amount')

  const allocated = sumCents(lines.map(line => line.amountCents))
  const differenceCents = source.amountCents - allocated
  if (differenceCents !== 0) {
    errors.push(`allocation lines must sum to the source row (off by ${differenceCents} cents)`)
  }
  const unresolved = lines.filter(line => line.treatment === 'unresolved')
  if (unresolved.length > 0 && differenceCents !== 0) {
    errors.push('unresolved line must equal the exact remainder')
  }

  return { ok: errors.length === 0, differenceCents, errors }
}

/** Build the single `unresolved` line that closes a remainder, if any. */
export function unresolvedLineFor(
  source: AllocationSourceInput,
  lines: AllocationLineInput[],
): AllocationLineInput | null {
  const differenceCents = source.amountCents - sumCents(lines.map(line => line.amountCents))
  if (differenceCents === 0) return null
  return { amountCents: differenceCents, treatment: 'unresolved' }
}

export type PropertyTotal = {
  workspaceId: string
  rentIncomeCents: Cents
  expenseCents: Cents
  refundableDepositCents: Cents
}

export type DepositBalanceDelta = {
  depositRef: string
  deltaCents: Cents
}

export type AllocationEffects = {
  rentIncomeCents: Cents
  expenseCents: Cents
  refundableDepositCents: Cents
  excludedCents: Cents
  unresolvedCents: Cents
  propertyTotals: PropertyTotal[]
  depositBalances: DepositBalanceDelta[]
}

/**
 * Compute the report effects of a set of allocation lines. Rent income and the
 * tenant deposit balance are derived from the same lines, so moving rent out of
 * a deposit updates both together.
 */
export function allocationEffects(lines: AllocationLineInput[]): AllocationEffects {
  for (const line of lines) assertCents(line.amountCents, 'allocation line amount')

  const effects: AllocationEffects = {
    rentIncomeCents: 0,
    expenseCents: 0,
    refundableDepositCents: 0,
    excludedCents: 0,
    unresolvedCents: 0,
    propertyTotals: [],
    depositBalances: [],
  }

  const propertyMap = new Map<string, PropertyTotal>()
  const depositMap = new Map<string, Cents>()

  for (const line of lines) {
    switch (line.treatment) {
      case 'rent_income':
        effects.rentIncomeCents += line.amountCents
        break
      case 'expense':
        effects.expenseCents += line.amountCents
        break
      case 'refundable_deposit':
        effects.refundableDepositCents += line.amountCents
        break
      case 'excluded':
        effects.excludedCents += line.amountCents
        break
      case 'unresolved':
        effects.unresolvedCents += line.amountCents
        break
      default: {
        const exhaustive: never = line.treatment
        throw new TaxCloseError(`unknown treatment: ${String(exhaustive)}`)
      }
    }

    if (line.workspaceId) {
      const entry = propertyMap.get(line.workspaceId) ?? {
        workspaceId: line.workspaceId, rentIncomeCents: 0, expenseCents: 0, refundableDepositCents: 0,
      }
      if (line.treatment === 'rent_income') entry.rentIncomeCents += line.amountCents
      if (line.treatment === 'expense') entry.expenseCents += line.amountCents
      if (line.treatment === 'refundable_deposit') entry.refundableDepositCents += line.amountCents
      propertyMap.set(line.workspaceId, entry)
    }

    if (line.treatment === 'refundable_deposit' && line.depositRef) {
      depositMap.set(line.depositRef, (depositMap.get(line.depositRef) ?? 0) + line.amountCents)
    }
  }

  effects.propertyTotals = [...propertyMap.values()].sort((a, b) => a.workspaceId.localeCompare(b.workspaceId))
  effects.depositBalances = [...depositMap.entries()]
    .map(([depositRef, deltaCents]) => ({ depositRef, deltaCents }))
    .sort((a, b) => a.depositRef.localeCompare(b.depositRef))

  return effects
}
