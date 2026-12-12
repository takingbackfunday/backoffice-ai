/**
 * Debt-split batch policy (Checkpoint C): payload schema, sealing and
 * verification for the stored proposal. Modeled on the allocation-batch /
 * ledger-change-set stores: immutable payload, `reviewVersion` seal over
 * the canonical payload, request-id idempotency, 30-minute review window.
 *
 * Verification (readPayload) re-checks every invariant that matters at
 * apply time: per-payment Σ lines == parent amount exactly, principal
 * lines carry this batch's debtId, interest lines carry none, rows are
 * distinct and sorted, and the seal matches — a tampered or truncated
 * payload can never be applied.
 */
import { z } from 'zod/v4'
import { parseCents } from '@/lib/tax-close/types'
import { hashCanonical } from '@/lib/tax-close/snapshot'

export const DEBT_SPLIT_VERSION = 1
export const DEBT_SPLIT_LIFETIME_MS = 30 * 60_000
export const DEBT_SPLIT_MAX_ROWS = 200

export const debtSplitBatchId = z.uuid()
export const debtSplitAction = z.enum(['apply', 'discard'])
export const reviewVersionDigest = z.string().regex(/^[a-f0-9]{64}$/)

export class DebtSplitError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 410 | 503,
    message: string,
    readonly code?: string,
  ) {
    super(message)
  }
}

export const debtNotFound = () => new DebtSplitError(404, 'Record not found.')
export const batchNotFound = () => new DebtSplitError(404, 'Record not found.')
export const staleBatch = () =>
  new DebtSplitError(409, 'The debt, rule, anchors or payments changed since this proposal. Discard it and preview again.', 'STALE_DEBT_SPLIT_BATCH')
const invalidSnapshot = () => new DebtSplitError(409, 'This proposal cannot be verified.')

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const storedId = z.string().min(1)

export const debtSplitLine = z.strictObject({
  kind: z.enum(['PRINCIPAL', 'INTEREST', 'ESCROW']),
  amountCents: z.number().int(),
  categoryId: storedId.nullable(),
  categoryName: z.string().nullable(),
  workspaceId: storedId.nullable(),
  projectName: z.string().nullable(),
  debtId: storedId.nullable(),
})
export type DebtSplitLine = z.output<typeof debtSplitLine>

export const debtSplitRow = z.strictObject({
  transactionId: storedId,
  accountId: storedId,
  accountName: z.string(),
  currency: z.string(),
  date: z.iso.datetime({ precision: 3 }),
  amount: z.string().regex(/^-?\d+\.\d{2}$/),
  description: z.string(),
  splitRevision: z.number().int().min(0),
  fingerprint: digest,
  odd: z.boolean(),
  lines: z.array(debtSplitLine).min(1).max(50),
})
export type DebtSplitRow = z.output<typeof debtSplitRow>

export const debtSplitPayload = z.strictObject({
  version: z.literal(DEBT_SPLIT_VERSION),
  debtId: storedId,
  debtLabel: z.string(),
  selectedCount: z.number().int().min(1).max(DEBT_SPLIT_MAX_ROWS),
  meta: z.strictObject({
    mode: z.enum(['ANCHORED', 'FIXED']),
    scheduledPaymentCents: z.number().int().positive(),
    rateMilliPct: z.number().int().min(0),
    anchorFromDate: z.string().nullable(),
    anchorToDate: z.string().nullable(),
    openingBalanceCents: z.number().int().nullable(),
    closingBalanceCents: z.number().int().nullable(),
    windowPrincipalCents: z.number().int().nullable(),
    windowInterestCents: z.number().int().nullable(),
    interest1098Cents: z.number().int().nullable(),
    trueUpAdjustmentCents: z.number().int().nullable(),
    excessAsPrincipal: z.boolean(),
    // PITI escrow snapshot (R3; present only when the rule configured escrow
    // at proposal time — legacy v1 payloads omit it and parse unchanged).
    escrowMode: z.enum(['FIXED_MONTHLY', 'PER_PAYMENT_OVERRIDE']).optional(),
    scheduledEscrowCents: z.number().int().min(0).nullable().optional(),
    escrowCategoryId: storedId.nullable().optional(),
    // Owner-entered fixed splits (present only in FIXED-mode batches);
    // stored so review/resolve recompute the identical preview.
    fixedSplits: z.array(z.strictObject({
      transactionId: z.string().min(1).max(128),
      principalCents: z.number().int().min(0).max(1_000_000_000_000),
      interestCents: z.number().int().min(0).max(1_000_000_000_000),
      escrowCents: z.number().int().min(0).max(1_000_000_000_000).optional(),
    })).min(1).max(DEBT_SPLIT_MAX_ROWS).optional(),
  }),
  rows: z.array(debtSplitRow).min(1).max(DEBT_SPLIT_MAX_ROWS),
})
export type DebtSplitPayload = z.output<typeof debtSplitPayload>

export function sealDebtSplitPayload(batchId: string, payload: unknown): string {
  return hashCanonical([batchId, payload])
}

function invariantError(): never {
  throw invalidSnapshot()
}

/** Parse + fully verify a stored payload against its seal and Σ invariants. */
export function readDebtSplitPayload(record: {
  id: string
  payload: unknown
  payloadVersion: number
  reviewVersion: string
  debtId: string
  selectedCount: number
  changedCount: number
}): DebtSplitPayload {
  if (record.payloadVersion !== DEBT_SPLIT_VERSION) invariantError()
  const parsed = debtSplitPayload.safeParse(record.payload)
  if (!parsed.success) invariantError()
  const payload = parsed.data
  if (payload.debtId !== record.debtId) invariantError()
  if (payload.selectedCount !== record.selectedCount || payload.rows.length !== record.changedCount) invariantError()
  if (payload.rows.length !== payload.selectedCount) invariantError()
  for (let i = 0; i < payload.rows.length; i++) {
    const row = payload.rows[i]
    if (i > 0 && payload.rows[i - 1].transactionId >= row.transactionId) invariantError()
    let parentCents: number
    try {
      parentCents = parseCents(row.amount)
    } catch {
      return invariantError()
    }
    const lineSum = row.lines.reduce((sum, line) => sum + line.amountCents, 0)
    if (lineSum !== parentCents) invariantError()
    for (const line of row.lines) {
      if (line.amountCents === 0) invariantError()
      if (line.kind === 'PRINCIPAL' && line.debtId !== payload.debtId) invariantError()
      if (line.kind === 'INTEREST' && line.debtId !== null) invariantError()
      if (line.kind === 'ESCROW') {
        if (line.debtId !== payload.debtId) invariantError()
        if (!payload.meta.escrowMode) invariantError()
        if (payload.meta.escrowCategoryId != null && line.categoryId !== payload.meta.escrowCategoryId) invariantError()
      }
    }
  }
  if (sealDebtSplitPayload(record.id, payload) !== record.reviewVersion) invariantError()
  return payload
}
