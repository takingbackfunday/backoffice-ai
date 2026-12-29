/**
 * Client-side helpers for the tax-close screens. All money stays integer
 * cents end to end — parse/format use string math, never floats.
 */
import type { ScopedStatementChecks } from '@/lib/source-statements/check'

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message)
  }
}

type Envelope<T> = { data: T | null; error: string | null; meta?: { code?: string } }

export async function taxApi<T>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? 'GET',
    headers: init.body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: init.signal,
  })
  const envelope = (await res.json().catch(() => null)) as Envelope<T> | null
  if (!res.ok || !envelope || envelope.error) {
    throw new ApiError(envelope?.error ?? 'Request failed. Please try again.', res.status, envelope?.meta?.code)
  }
  return envelope.data as T
}

const CENTS_RE = /^-?\d{1,14}(?:\.\d{1,2})?$/

/** `"-1234.50"` → `-123450`; throws on non-money input. No floats involved. */
export function parseMoneyToCents(raw: string): number {
  const trimmed = raw.trim()
  if (!CENTS_RE.test(trimmed)) throw new Error(`Enter an amount like 1234.50, got "${raw}"`)
  const negative = trimmed.startsWith('-')
  const bare = negative ? trimmed.slice(1) : trimmed
  const [dollars, fraction = ''] = bare.split('.')
  // String-level cents: no float drift. Values past the 1e12 cap are rejected;
  // any imprecise parse is far above the cap and still rejected.
  const cents = Number(`${dollars}${(fraction + '00').slice(0, 2)}`)
  const signed = negative ? -cents : cents
  if (!Number.isSafeInteger(signed) || signed > 1_000_000_000_000 || signed < -1_000_000_000_000) {
    throw new Error('Amount is outside the supported range.')
  }
  return signed
}

/** Integer cents → `"-1,234.50"` (no currency symbol; the column is the unit). */
export function formatCents(cents: number): string {
  const negative = cents < 0
  const abs = Math.abs(cents)
  const dollars = Math.trunc(abs / 100)
  const rem = abs % 100
  const grouped = dollars.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${negative ? '-' : ''}${grouped}.${String(rem).padStart(2, '0')}`
}

/** Server-shape mirrors of the service DTOs (plain JSON). */
export type CloseStatusPeriod = {
  periodId: string; accountId: string; period: string; currency: string; status: string
}
/** Canonical-first read of proration targets (legacy fallback). */
export function targetProjectIdsOf(
  value: { targetProjectIds?: string[]; targetWorkspaceIds?: string[] } | null | undefined,
): string[] {
  if (!value) return []
  if (value.targetProjectIds !== undefined) return value.targetProjectIds
  return value.targetWorkspaceIds ?? []
}

export type CloseStatus = {
  closeId: string; taxYear: number; projectId?: string | null; workspaceId?: string | null; status: string
  periods: CloseStatusPeriod[]; counts: Record<string, number>
}
export type CloseSummary = {
  id: string; taxYear: number; projectId?: string | null; workspaceId?: string | null; filingOwner: string | null
  accountIds: string[]; status: string; createdAt: string; updatedAt: string
}
export type AllocationLineDto = {
  amountCents: number; treatment: string
  projectId?: string | null; workspaceId?: string | null; filingOwner?: string | null
  tenantRef?: string | null; depositRef?: string | null; evidenceRef?: string | null
}
export type CloseTransaction = {
  id: string; accountId: string; accountName: string; date: string; amountCents: number
  description: string; currency: string
  allocation: { version: number; revision: number; lines: AllocationLineDto[] } | null
}
/** Mirror of `StatementPeriodPreview` in `@/lib/tax-close/service` (Slice D3). */
export type PeriodPreview = {
  basis: 'owner_attested' | 'bank_comparison' | 'missing_statement'
  status: string
  storedStatus: string
  staleAgainstStoredStatus: boolean
  asOf: string
  statementProvided: boolean
  statementActivityCents: number
  ledgerActivityCents: number
  openingBalanceCents: number
  closingBalanceCents: number
  expectedClosingCents: number
  balanceDifferenceCents: number
  balanceTies: boolean
  matches: { statementLineId: string; ledgerEntryId: string }[]
  unmatchedStatementLineIds: string[]
  unmatchedLedgerEntryIds: string[]
  unexplainedLedgerEntryIds: string[]
  timingItems: { id: string | null; amountCents: number; reason: string; cleared: boolean; explainsLedgerEntryId: string | null }[]
  unexplainedDifferenceCents: number
  reasons: string[]
}
export type PeriodDetail = {
  periodId: string; closeId: string; accountId: string; period: string; currency: string; status: string
  openingBalanceCents: number; closingBalanceCents: number; statementActivityCents: number
  sourceEvidence: string | null
  attestationKind?: string | null
  attestationNote?: string | null
  attestedAt?: string | null
  lines: { id: string; date: string; amountCents: number; reference: string | null; transactionId: string | null }[]
  timingItems: { id: string; amountCents: number; reason: string; state: string; clearedTransactionId: string | null }[]
  ledgerEntries: { id: string; date: string; amountCents: number; description: string }[]
  /** Read-only live preview; absent only on legacy cached payloads. */
  preview?: PeriodPreview
  /**
   * F4 read-only automatic bank check (owner UI only), separate from the
   * formal Tax Close preview/status above. Absent when the source-check
   * flag is off or on legacy cached payloads.
   */
  sourceChecks?: ScopedStatementChecks
}
export type TaxCloseReportDto = {
  closeId: string; taxYear: number; projectId?: string | null; workspaceId?: string | null; generatedAt: string
  reconciliation: CloseStatus
  bridge: { buckets: Record<string, { inflowCents: number; outflowCents: number; netCents: number; count: number }>; candidateIncomeCents: number; candidateExpenseCents: number; unresolvedCents: number; excludedCents: number }
  propertyTotals: { projectId?: string; workspaceId?: string; rentIncomeCents: number; expenseCents: number; refundableDepositCents: number }[]
  sharedOverheadTotals?: TaxCloseReportDto['propertyTotals']
  depositBalances: { depositRef: string; deltaCents: number }[]
  nonCashAdjustments?: { id: string; projectId?: string; workspaceId?: string; date: string; amountCents: number; currency: string; label: string }[]
  taxWarnings?: Awaited<ReturnType<typeof import('@/lib/tax-warnings/service').loadScopedTaxWarnings>>
  periodLockAvailable?: boolean
  candidateTaxLines: { rentIncomeCents: number; expenseCents: number }
  unresolvedItems: { transactionId: string; amountCents: number; reason: string }[]
  unresolvedCount: number
  allocationVersions: Record<string, number>
  finalReview: {
    previewHash: string | null; blockers: string[]; unreadyPeriods: number; regime: 'SCHEDULE_E'; basis: 'CASH'
    reconciledCount: number; ownerAttestedCount: number
    ownerAttestedPeriods: { accountId: string; accountName: string; period: string; kind: string | null; note: string | null; attestedAt: string | null }[]
  }
}
export type ProposedMatchLeg = {
  transactionId: string
  accountId: string
  accountName: string
  accountReference: string
  date: string
  description: string
  amountCents: number
  currency: string
}
export type ProposedMatch = {
  kind: 'TRANSFER' | 'CARD_SETTLEMENT'
  fromTransactionId: string
  toTransactionId: string
  matchedCents: number
  remainderCents: number
  // Earlier proposal responses contain only IDs and amounts.
  fromLeg?: ProposedMatchLeg
  toLeg?: ProposedMatchLeg
}
export type MovementCandidate = ProposedMatch & {
  reviewHash?: string | null
  blockedReason?: string | null
  refundLabelConflict?: boolean
}
export type MovementProposal = {
  closeId?: string
  closeUpdatedAt?: string
  matches: MovementCandidate[]
  unmatchedTransactionIds: string[]
  alreadyMatchedPairCount?: number
}
export type SavedMovementMatch = {
  id: string
  kind: 'TRANSFER' | 'CARD_SETTLEMENT'
  matchedCents: number
  remainderCents: number
  createdAt: string
  fromLeg: ProposedMatchLeg | null
  toLeg: ProposedMatchLeg | null
}
export type CloseMovementMatches = {
  closeId: string
  closeUpdatedAt: string
  editable: boolean
  lockedThroughDate: string | null
  matches: SavedMovementMatch[]
}
export type SnapshotSummary = { id: string; revision: number; contentHash: string; isDraft: boolean; taxMapVersion: string; createdAt: string }
