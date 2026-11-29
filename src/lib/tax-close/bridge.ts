/**
 * Rule 3 — Build a disjoint bridge.
 *
 * Every allocation line belongs to exactly one bucket: candidate
 * income/expense, balance-sheet or other excluded activity, or unresolved.
 * Signed inflows and outflows are preserved inside each bucket so both sides
 * tie back to the gross ledger. A matched card settlement is excluded; the
 * original purchase keeps its own treatment, so settling a card never creates
 * a second deduction. Unknowns stay visible and out of the candidate tax lines.
 */

import { Cents, assertCents } from './types'
import { AllocationTreatment } from './allocate'

export type BridgeBucket = 'candidate' | 'excluded' | 'unresolved'

export type BridgeLineInput = {
  transactionId: string
  amountCents: Cents
  treatment: AllocationTreatment
  /** True for the settlement leg of a matched transfer / card settlement. */
  isMatchedSettlement?: boolean
}

export type BridgeBucketTotals = {
  inflowCents: Cents
  outflowCents: Cents
  netCents: Cents
  count: number
}

export type BridgeResult = {
  buckets: Record<BridgeBucket, BridgeBucketTotals>
  candidateIncomeCents: Cents
  candidateExpenseCents: Cents
  grossNetCents: Cents
  accountedNetCents: Cents
  unresolvedNetCents: Cents
  ties: boolean
  violations: string[]
}

export function classifyBridgeLine(line: BridgeLineInput): BridgeBucket {
  if (line.isMatchedSettlement) return 'excluded'
  switch (line.treatment) {
    case 'rent_income':
    case 'expense':
      return 'candidate'
    case 'refundable_deposit':
    case 'excluded':
      return 'excluded'
    case 'unresolved':
      return 'unresolved'
    default: {
      const exhaustive: never = line.treatment
      throw new Error(`unknown treatment: ${String(exhaustive)}`)
    }
  }
}

function emptyBucket(): BridgeBucketTotals {
  return { inflowCents: 0, outflowCents: 0, netCents: 0, count: 0 }
}

function addToBucket(bucket: BridgeBucketTotals, amountCents: Cents): void {
  if (amountCents >= 0) bucket.inflowCents += amountCents
  else bucket.outflowCents += Math.abs(amountCents)
  bucket.netCents += amountCents
  bucket.count += 1
}

/**
 * @param lines Allocation lines to place in the bridge.
 * @param expectedGrossCents Optional gross-ledger net to tie against.
 */
export function buildBridge(lines: BridgeLineInput[], expectedGrossCents?: Cents): BridgeResult {
  const buckets: Record<BridgeBucket, BridgeBucketTotals> = {
    candidate: emptyBucket(),
    excluded: emptyBucket(),
    unresolved: emptyBucket(),
  }
  const violations: string[] = []
  let grossNetCents = 0
  let candidateIncomeCents = 0
  let candidateExpenseCents = 0

  for (const line of lines) {
    assertCents(line.amountCents, `line ${line.transactionId} amount`)
    const bucketName = classifyBridgeLine(line)
    addToBucket(buckets[bucketName], line.amountCents)
    grossNetCents += line.amountCents
    if (bucketName === 'candidate') {
      if (line.amountCents >= 0) candidateIncomeCents += line.amountCents
      else candidateExpenseCents += Math.abs(line.amountCents)
    }
  }

  const accountedNetCents =
    buckets.candidate.netCents + buckets.excluded.netCents + buckets.unresolved.netCents
  if (accountedNetCents !== grossNetCents) {
    violations.push(`buckets do not tie to gross ledger (off by ${grossNetCents - accountedNetCents} cents)`)
  }
  if (expectedGrossCents !== undefined && grossNetCents !== expectedGrossCents) {
    violations.push(`gross ledger does not match expected (off by ${expectedGrossCents - grossNetCents} cents)`)
  }

  return {
    buckets,
    candidateIncomeCents,
    candidateExpenseCents,
    grossNetCents,
    accountedNetCents,
    unresolvedNetCents: buckets.unresolved.netCents,
    ties: violations.length === 0,
    violations,
  }
}
