/**
 * Shared-overhead proration — pure BigInt largest-remainder apportionment.
 *
 * Splits the SHARED_OVERHEAD Schedule E pool (per Schedule E line, and per
 * Line 19 description) across target STANDARD properties. For every pool
 * entry the shares sum back to the entry total to the cent:
 * `Σ share_i === T`. Source ledger rows are never touched; this only
 * redistributes presentation inside the Schedule E workpaper.
 */

import { Cents, assertCents } from './types'
import {
  ScheduleELineCode, ScheduleEWorkpaper, finalizeScheduleEProperty,
} from './schedule-e'

export const PRORATION_METHODS = [
  'EQUAL', 'UNIT_COUNT', 'SQUARE_FOOTAGE', 'GROSS_RENT_SHARE', 'CUSTOM_WEIGHTS',
] as const
export type ProrationMethod = (typeof PRORATION_METHODS)[number]

export class ProrationError extends Error {
  readonly status = 400
}

export type ProrationPolicyInput = {
  method: ProrationMethod
  targetWorkspaceIds: string[]
  /** Required (positive integers) for CUSTOM_WEIGHTS; ignored otherwise. */
  customWeights?: Record<string, number> | null
  /** Scale weights by days owned in the tax year. Defaults to true. */
  timeWeighted?: boolean
  /** Include vacant LAND targets. Defaults to false. */
  includeLand?: boolean
}

/** Caller-resolved property facts the weights are computed from. */
export type ProrationTargetInfo = {
  workspaceId: string
  /** PropertyType enum value; 'LAND' is excluded unless includeLand. */
  propertyType?: string | null
  unitCount?: number
  /** Σ unit square footage, already falling back to property square footage. */
  squareFootage?: number | null
  /** Candidate Line 3 (cash + non-cash) cents for GROSS_RENT_SHARE. */
  grossRentCents?: Cents
  /** YYYY-MM-DD; null means owned for the full year (with a warning when time-weighted). */
  purchaseDate?: string | null
  disposedDate?: string | null
}

export type ProrationPoolEntry = {
  lineCode: ScheduleELineCode
  /** Line 19 description key; null for lines 3–18. */
  description: string | null
  /** Pool total in Schedule E presentation cents (expense magnitudes positive). */
  totalCents: Cents
}

export type ProrationAllocation = {
  workspaceId: string
  lineCode: ScheduleELineCode
  description: string | null
  amountCents: Cents
}

export type ProrationWeightRow = {
  workspaceId: string
  /** BigInt weight serialized as a string for JSON snapshots. */
  weight: string
  daysOwned: number
}

export type ProrationResult = {
  method: ProrationMethod
  timeWeighted: boolean
  includeLand: boolean
  weights: ProrationWeightRow[]
  allocations: ProrationAllocation[]
  /** The exact pool that was distributed (for the Proration Schedule tab). */
  pool: ProrationPoolEntry[]
  warnings: string[]
}

function daysInYear(year: number): number {
  return ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0) ? 366 : 365
}

const DAY_MS = 86_400_000

function parseDay(value: string): number {
  const ms = Date.parse(`${value}T00:00:00Z`)
  if (!Number.isFinite(ms)) throw new ProrationError(`Invalid date: ${value}`)
  return ms
}

/** Inclusive overlap between [purchaseDate, disposedDate] and the tax year. */
export function daysOwnedInTaxYear(
  purchaseDate: string | null | undefined,
  disposedDate: string | null | undefined,
  taxYear: number,
): { days: number; missingPurchaseDate: boolean } {
  const yearStart = parseDay(`${taxYear}-01-01`)
  const yearEnd = parseDay(`${taxYear}-12-31`)
  if (!purchaseDate) return { days: daysInYear(taxYear), missingPurchaseDate: true }
  const start = Math.max(parseDay(purchaseDate), yearStart)
  const end = disposedDate ? Math.min(parseDay(disposedDate), yearEnd) : yearEnd
  if (end < start) return { days: 0, missingPurchaseDate: false }
  return { days: Math.round((end - start) / DAY_MS) + 1, missingPurchaseDate: false }
}

function baseWeight(target: ProrationTargetInfo, policy: ProrationPolicyInput): bigint {
  switch (policy.method) {
    case 'EQUAL':
      return BigInt(1)
    case 'UNIT_COUNT': {
      const count = target.unitCount ?? 0
      if (!Number.isSafeInteger(count) || count < 1) {
        throw new ProrationError(`UNIT_COUNT proration needs at least one unit for property ${target.workspaceId}. Add units or choose another method.`)
      }
      return BigInt(count)
    }
    case 'SQUARE_FOOTAGE': {
      const sqft = target.squareFootage ?? 0
      if (!Number.isSafeInteger(sqft) || sqft <= 0) {
        throw new ProrationError(`SQUARE_FOOTAGE proration needs square footage for property ${target.workspaceId}. Add it or choose another method.`)
      }
      return BigInt(sqft)
    }
    case 'GROSS_RENT_SHARE': {
      const rent = target.grossRentCents ?? 0
      assertCents(rent, 'gross rent share')
      return rent > 0 ? BigInt(rent) : BigInt(0)
    }
    case 'CUSTOM_WEIGHTS': {
      const weight = policy.customWeights?.[target.workspaceId]
      if (!weight || !Number.isSafeInteger(weight) || weight <= 0) {
        throw new ProrationError(`CUSTOM_WEIGHTS proration needs a positive integer weight for property ${target.workspaceId}.`)
      }
      return BigInt(weight)
    }
    default: {
      const exhaustive: never = policy.method
      throw new ProrationError(`unknown proration method: ${String(exhaustive)}`)
    }
  }
}

/**
 * Largest-remainder apportionment of `totalCents` across weighted targets.
 * Ties on remainder break by workspaceId ascending. `Σ shares === total`.
 */
export function apportionCents(totalCents: Cents, weights: { workspaceId: string; weight: bigint }[]): Map<string, Cents> {
  assertCents(totalCents, 'proration total')
  const shares = new Map<string, Cents>(weights.map(target => [target.workspaceId, 0]))
  if (!weights.length) {
    if (totalCents !== 0) throw new ProrationError('Cannot prorate a non-zero shared-overhead pool with no target properties.')
    return shares
  }
  const totalWeight = weights.reduce((sum, target) => sum + target.weight, BigInt(0))
  if (totalWeight <= BigInt(0)) throw new ProrationError('Proration weights must sum to a positive value.')
  if (totalCents === 0) return shares

  const sign = totalCents < 0 ? -BigInt(1) : BigInt(1)
  const magnitude = BigInt(Math.abs(totalCents))
  const parts = weights.map(target => {
    const product = magnitude * target.weight
    return { workspaceId: target.workspaceId, base: product / totalWeight, remainder: product % totalWeight }
  })
  let leftover = magnitude - parts.reduce((sum, part) => sum + part.base, BigInt(0))
  const ranked = [...parts].sort((a, b) =>
    a.remainder === b.remainder
      ? a.workspaceId.localeCompare(b.workspaceId)
      : a.remainder > b.remainder ? -1 : 1)
  for (const part of parts) shares.set(part.workspaceId, Number(sign * part.base))
  for (const part of ranked) {
    if (leftover <= BigInt(0)) break
    shares.set(part.workspaceId, shares.get(part.workspaceId)! + Number(sign))
    leftover -= BigInt(1)
  }
  return shares
}

/**
 * Distribute the shared-overhead pool across the policy targets. LAND
 * targets are excluded unless `includeLand`; a policy that ends up with no
 * eligible targets is an error rather than a silent no-op.
 */
export function prorateSharedOverhead(input: {
  policy: ProrationPolicyInput
  targets: ProrationTargetInfo[]
  pool: ProrationPoolEntry[]
  taxYear: number
}): ProrationResult {
  const { policy, taxYear } = input
  const timeWeighted = policy.timeWeighted ?? true
  const includeLand = policy.includeLand ?? false
  const warnings: string[] = []

  const eligible = input.targets.filter(target =>
    (includeLand || target.propertyType !== 'LAND') && policy.targetWorkspaceIds.includes(target.workspaceId))
  // Deterministic order regardless of caller ordering.
  eligible.sort((a, b) => a.workspaceId.localeCompare(b.workspaceId))
  if (!eligible.length) {
    throw new ProrationError('No eligible target properties for proration. Select at least one standard property (LAND needs includeLand).')
  }

  const weightRows: ProrationWeightRow[] = []
  const weights: { workspaceId: string; weight: bigint }[] = []
  for (const target of eligible) {
    let weight = baseWeight(target, policy)
    let daysOwned = daysInYear(taxYear)
    if (timeWeighted) {
      const owned = daysOwnedInTaxYear(target.purchaseDate, target.disposedDate, taxYear)
      daysOwned = owned.days
      if (owned.missingPurchaseDate) warnings.push(`MISSING_PURCHASE_DATE:${target.workspaceId}`)
      weight *= BigInt(daysOwned)
    }
    weights.push({ workspaceId: target.workspaceId, weight })
    weightRows.push({ workspaceId: target.workspaceId, weight: weight.toString(), daysOwned })
  }
  if (policy.method === 'GROSS_RENT_SHARE' && weights.every(target => target.weight <= BigInt(0))) {
    throw new ProrationError('GROSS_RENT_SHARE proration has no positive rent among the target properties. Choose another method.')
  }

  const allocations: ProrationAllocation[] = []
  for (const entry of input.pool) {
    assertCents(entry.totalCents, 'proration pool entry')
    const shares = apportionCents(entry.totalCents, weights)
    for (const target of eligible) {
      allocations.push({
        workspaceId: target.workspaceId,
        lineCode: entry.lineCode,
        description: entry.description,
        amountCents: shares.get(target.workspaceId) ?? 0,
      })
    }
  }

  return {
    method: policy.method,
    timeWeighted,
    includeLand,
    weights: weightRows,
    allocations,
    pool: input.pool,
    warnings,
  }
}

/** The pool a workpaper presents for proration: overhead lines + Line 19 detail, totals only. */
export function sharedOverheadPool(workpaper: ScheduleEWorkpaper): ProrationPoolEntry[] {
  if (!workpaper.sharedOverhead) return []
  const overhead = workpaper.sharedOverhead
  const pool: ProrationPoolEntry[] = []
  for (const line of overhead.lines) {
    const totalCents = line.directCashCents + line.directNonCashCents
    if (line.lineCode === 'LINE_19_OTHER') {
      for (const detail of overhead.line19Detail) {
        pool.push({
          lineCode: line.lineCode,
          description: detail.description,
          totalCents: detail.directCashCents + detail.directNonCashCents,
        })
      }
    } else if (totalCents !== 0) {
      pool.push({ lineCode: line.lineCode, description: null, totalCents })
    }
  }
  return pool.sort((a, b) => a.lineCode.localeCompare(b.lineCode) || String(a.description).localeCompare(String(b.description)))
}

/**
 * Fold a proration result into a workpaper: each target property gains
 * `proratedOverheadCents` per line (and per Line 19 description), and the
 * shared-overhead column is dropped. Direct amounts are never mutated.
 */
export function applyProration(workpaper: ScheduleEWorkpaper, result: ProrationResult): ScheduleEWorkpaper {
  const properties = workpaper.properties.map(property => structuredClone(property))
  const byId = new Map(properties.map(property => [property.workspaceId, property]))
  for (const allocation of result.allocations) {
    const property = byId.get(allocation.workspaceId)
    if (!property) throw new ProrationError(`Proration target ${allocation.workspaceId} is not a Schedule E property in this close.`)
    const line = property.lines.find(entry => entry.lineCode === allocation.lineCode)!
    line.proratedOverheadCents += allocation.amountCents
    if (allocation.lineCode === 'LINE_19_OTHER' && allocation.description) {
      let detail = property.line19Detail.find(row => row.description === allocation.description)
      if (!detail) {
        detail = {
          workspaceId: property.workspaceId,
          description: allocation.description,
          directCashCents: 0,
          directNonCashCents: 0,
          proratedOverheadCents: 0,
          totalCents: 0,
        }
        property.line19Detail.push(detail)
      }
      detail.proratedOverheadCents += allocation.amountCents
    }
  }
  for (const property of properties) {
    property.line19Detail.sort((a, b) => a.description.localeCompare(b.description))
    finalizeScheduleEProperty(property)
  }
  return { disclaimer: workpaper.disclaimer, properties, sharedOverhead: null }
}
