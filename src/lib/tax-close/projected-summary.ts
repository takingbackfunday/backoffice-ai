import { buildBridge, type BridgeLineInput } from './bridge'

export type ProjectedCloseSummary = {
  confirmed: false
  disclaimer: 'Projected from current ledger categories; not confirmed allocations or filing figures.'
  projectedRentIncomeCents: number
  projectedExpenseCents: number
  projectedExcludedCents: number
  readyToAllocateNowCount: number
  unlockableWithFilingOwnerCount: number
  blockedByUnattributedProjectCount: number
  blockedByGuardrailCount: number
}

type ProjectionPass = {
  selected: readonly { sourceFingerprint: readonly unknown[]; line: { amountCents: number; treatment: BridgeLineInput['treatment'] } }[]
  exceptions: readonly { transactionId: string; reason: string }[]
}

function distinctTransactionIds(pass: ProjectionPass): Set<string> {
  return new Set(pass.selected.map(row => String(row.sourceFingerprint[0])))
}

function distinctExceptionTransactions(pass: ProjectionPass, reason: string): number {
  return new Set(pass.exceptions.filter(item => item.reason === reason).map(item => item.transactionId)).size
}

export function buildProjectedSummary(pass1: ProjectionPass, pass2: ProjectionPass): ProjectedCloseSummary {
  const readyNow = distinctTransactionIds(pass1)
  const projected = distinctTransactionIds(pass2)
  const bridge = buildBridge(pass2.selected.map(row => ({
    transactionId: String(row.sourceFingerprint[0]),
    amountCents: row.line.amountCents,
    treatment: row.line.treatment,
  })))
  return {
    confirmed: false,
    disclaimer: 'Projected from current ledger categories; not confirmed allocations or filing figures.',
    projectedRentIncomeCents: bridge.candidateIncomeCents,
    projectedExpenseCents: bridge.candidateExpenseCents,
    projectedExcludedCents: bridge.buckets.excluded.netCents,
    readyToAllocateNowCount: readyNow.size,
    unlockableWithFilingOwnerCount: Math.max(0, projected.size - readyNow.size),
    blockedByUnattributedProjectCount: distinctExceptionTransactions(pass2, 'PROJECT_ATTRIBUTION'),
    blockedByGuardrailCount: distinctExceptionTransactions(pass2, 'GUARDRAIL'),
  }
}
