import type { SourceBasis, SourceCompleteness, SourceLineOutcome, SourceOutcomeCounts } from './policy'

export const OBSERVED_SCOPE_LIMIT = 'Checked imported rows only; no statement period was declared, so coverage is unknown.'
export const SCOPE_LIMIT_BATCH_ID = 'scope-limit'
export const SCOPE_LIMIT_MESSAGE = 'Too much statement history is in scope to check safely. Narrow the date range and try again.'

/** Calendar days and exact signed decimal strings, never display-rounded numbers. */
export type BankFact = { date: string; amount: string }
export type StatementFact = BankFact & { ordinal: number; description: string }
export type LedgerFact = BankFact & { id: string }
export type CheckLine = StatementFact & {
  transactionId: string | null
  outcome: SourceLineOutcome
  bankHash: string
  occurrence: number
}
export type CheckInput = {
  batchId: string
  accountId: string
  asOf: string
  accountCurrency: string
  currency: string
  currencyBasis: 'ACCOUNT' | 'DECLARED'
  basis: SourceBasis
  completeness: SourceCompleteness
  inputCount: number
  counts: SourceOutcomeCounts
  start: string | null
  end: string | null
  opening: string | null
  closing: string | null
  credits: string | null
  debits: string | null
  lines: CheckLine[]
  ledger: LedgerFact[]
  /** Later INSERTED facts on the same account, preserving original rather than allocated identity. */
  repairs: { bankHash: string; occurrence: number; transactionId: string }[]
}

export type StatementCheck = {
  status: 'pass' | 'difference' | 'internal_mismatch' | 'unavailable'
  batchId: string
  accountId: string
  asOf: string
  currency: string
  currencyBasis: 'ACCOUNT' | 'DECLARED'
  basis: SourceBasis
  from: string | null
  to: string | null
  limit: string | null
  matched: number
  netDifference: string | null // statement activity less in-period ledger activity
  missing: (StatementFact & { possibleRepairId?: string })[]
  changed: { statement: StatementFact; ledger: LedgerFact }[]
  extra: LedgerFact[]
  groups: (BankFact & { side: 'statement' | 'ledger'; count: number })[]
  discrepancies: { field: 'closing' | 'credits' | 'debits'; declared: string; calculated: string }[]
}

export type ScopedCheck =
  | (StatementCheck & { deliveryCount: number })
  | { status: 'failed'; batchId: string; asOf: string; deliveryCount: 1 }

export type ScopedStatementChecks = {
  asOf: string
  checks: ScopedCheck[]
}

export type FileCheck = StatementCheck | { status: 'failed'; batchId: string; asOf: string }
export type UploadChecks =
  | { kind: 'checked'; results: FileCheck[] }
  | { kind: 'unavailable' | 'failed'; asOf: string }
