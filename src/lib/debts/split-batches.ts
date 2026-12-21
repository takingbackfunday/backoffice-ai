/**
 * Debt-split batch store (Checkpoint C) — stored proposal modeled on the
 * allocation-batch pattern: immutable sealed payload, request-id
 * idempotency with a retired-request replay barrier, reviewVersion CAS,
 * 30-minute expiry, serializable transactions. Browser approval always
 * works; MCP resolution additionally requires `MCP_DIRECT_APPROVAL_ENABLED`
 * (enforced at the MCP layer, identical checks here).
 *
 * Apply is atomic: the batch claim and every payment's split write (via the
 * transaction-scoped split core) commit or roll back together, after
 * re-verifying that a fresh preview still produces exactly the proposed
 * lines for still-identical rows.
 */
import { randomUUID } from 'node:crypto'
import { z } from 'zod/v4'
import type { DebtSplitBatch, Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { ownedProjectIdSet } from '@/lib/owned-projects'
import { purgeDeadline } from '@/lib/finance/ledger-change-sets/retention-policy'
import { MAX_PAYLOAD_BYTES, QUOTA, QUOTA_WINDOW_MS } from '@/lib/finance/ledger-change-sets/policy'
import { hashCanonical } from '@/lib/tax-close/snapshot'
import { isSerializationConflict } from '@/lib/db-conflicts'
import { setTransactionSplitsInTx } from '@/lib/ledger/splits-service'
import { centsFromDecimal } from '@/lib/tax-close/types'
import { rateMilliPctFromPct, type FixedPaymentSplitInput } from './payment-splits'
import { recordSplitContributions } from './escrow-service'
import {
  DEBT_SPLIT_LIFETIME_MS, DEBT_SPLIT_MAX_ROWS, DEBT_SPLIT_VERSION, DebtSplitError, batchNotFound, debtSplitBatchId,
  readDebtSplitPayload, sealDebtSplitPayload, staleBatch,
  type DebtSplitPayload, type DebtSplitRow,
} from './policy'
import { previewForDebt, type DebtPreviewContext, type MatchedPaymentRow } from './service'
import { withAppUrl } from '@/lib/mcp/app-url'

export const debtSplitFixedSplitInput = z.strictObject({
  transactionId: z.string().min(1).max(128),
  principalCents: z.number().int().min(0).max(1_000_000_000_000),
  interestCents: z.number().int().min(0).max(1_000_000_000_000),
  escrowCents: z.number().int().min(0).max(1_000_000_000_000).optional(),
})

export const debtSplitProposalInput = z.strictObject({
  requestId: z.uuid().describe('Caller-generated UUID. Reuse for retries of this exact request.'),
  debtId: z.string().min(1).max(128),
  excessAsPrincipal: z.boolean().optional(),
  /** Owner-entered fixed splits: runs the proposal in FIXED mode (no anchors/rate consulted). */
  fixedSplits: z.array(debtSplitFixedSplitInput).min(1).max(DEBT_SPLIT_MAX_ROWS).optional(),
})
export type DebtSplitProposalInput = z.output<typeof debtSplitProposalInput>

const RETIRE_BATCH_SIZE = 100

function summary(batch: DebtSplitBatch, now: Date) {
  const status = batch.state === 'APPLIED' ? 'applied' : batch.state === 'DISCARDED' ? 'discarded'
    : now >= batch.expiresAt ? 'expired' : 'pending'
  return {
    id: batch.id,
    debtId: batch.debtId,
    status,
    selectedCount: batch.selectedCount,
    changedCount: batch.changedCount,
    reviewPath: `/transactions/debt-split-batches/${batch.id}`,
    appUrl: withAppUrl(`/transactions/debt-split-batches/${batch.id}`),
    expiresAt: batch.expiresAt.toISOString(),
    resolvedAt: batch.resolvedAt?.toISOString() ?? null,
  } as const
}
export type DebtSplitBatchSummary = ReturnType<typeof summary>

function code(error: unknown) {
  return error && typeof error === 'object' && 'code' in error ? error.code : null
}

const retiredRequest = () =>
  new DebtSplitError(410, 'This request ID was retired. Its receipt is no longer available and no proposal was created.')

async function atomic<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(fn, { isolationLevel: 'Serializable', timeout: 20_000 })
    } catch (error) {
      if (attempt < 2 && isSerializationConflict(error)) continue
      if (isSerializationConflict(error)) {
        throw new DebtSplitError(503, 'The ledger is busy. Check the proposal status and try again.')
      }
      throw error
    }
  }
}

function canonicalLines(lines: ReadonlyArray<{ transactionId: string; kind: string; amountCents: number }>): string[] {
  return lines.map((l) => `${l.transactionId}|${l.kind}|${l.amountCents}`).sort()
}

function payloadCanonicalLines(payload: DebtSplitPayload): string[] {
  return payload.rows.flatMap((row) =>
    row.lines.map((line) => `${row.transactionId}|${line.kind}|${line.amountCents}`),
  ).sort()
}

async function buildPayload(
  tx: Prisma.TransactionClient,
  context: DebtPreviewContext & { matched: MatchedPaymentRow[] },
): Promise<DebtSplitPayload> {
  const { debt, rule, preview, matched } = context
  const [principalCategory, interestCategory, escrowCategory, project] = await Promise.all([
    tx.category.findFirst({ where: { id: rule.principalCategoryId, userId: debt.userId }, select: { name: true } }),
    tx.category.findFirst({ where: { id: rule.interestCategoryId, userId: debt.userId }, select: { name: true } }),
    rule.escrowCategoryId
      ? tx.category.findFirst({ where: { id: rule.escrowCategoryId, userId: debt.userId }, select: { name: true } })
      : null,
    rule.projectId
      ? tx.project.findFirst({ where: { id: rule.projectId, userId: debt.userId }, select: { name: true } })
      : null,
  ])
  if (!principalCategory || !interestCategory || (rule.projectId !== null && !project)) throw staleBatch()
  if (preview.lines.some((line) => line.kind === 'ESCROW') && (!rule.escrowCategoryId || !escrowCategory)) throw staleBatch()
  const categoryFor = (kind: string) =>
    kind === 'PRINCIPAL' ? principalCategory : kind === 'ESCROW' ? escrowCategory : interestCategory
  const categoryIdFor = (kind: string) =>
    kind === 'PRINCIPAL' ? rule.principalCategoryId : kind === 'ESCROW' ? rule.escrowCategoryId : rule.interestCategoryId

  const previewByTransaction = new Map(preview.payments.map((p) => [p.transactionId, p]))
  const rows: DebtSplitRow[] = [...matched]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((txRow) => {
      const proposed = previewByTransaction.get(txRow.id)
      if (!proposed) throw staleBatch()
      const lines = preview.lines
        .filter((line) => line.transactionId === txRow.id)
        .map((line) => ({
          kind: line.kind,
          amountCents: line.amountCents,
          categoryId: categoryIdFor(line.kind),
          categoryName: categoryFor(line.kind)?.name ?? null,
          workspaceId: rule.projectId,
          projectName: project?.name ?? null,
          // Principal and escrow lines both belong to this debt; interest never does.
          debtId: line.kind === 'INTEREST' ? null : debt.id,
        }))
      return {
        transactionId: txRow.id,
        accountId: txRow.accountId,
        accountName: txRow.account.name,
        currency: txRow.account.currency,
        date: txRow.date.toISOString(),
        amount: txRow.amount.toFixed(2),
        description: txRow.description,
        splitRevision: txRow.splitRevision,
        fingerprint: hashCanonical([
          txRow.id, txRow.accountId, txRow.updatedAt.toISOString(), txRow.date.toISOString(),
          txRow.amount.toFixed(2), txRow.description, txRow.splitRevision,
        ]),
        odd: proposed.flags.includes('EXTRA_OR_ODD_PAYMENT'),
        lines,
      }
    })

  return {
    version: DEBT_SPLIT_VERSION,
    debtId: debt.id,
    debtLabel: debt.creditor,
    selectedCount: rows.length,
    meta: {
      mode: preview.mode,
      scheduledPaymentCents: centsFromDecimal(rule.scheduledPayment),
      rateMilliPct: debt.interestRatePct === null ? 0 : rateMilliPctFromPct(debt.interestRatePct.toString()),
      anchorFromDate: preview.window?.anchorFromDate ?? null,
      anchorToDate: preview.window?.anchorToDate ?? null,
      openingBalanceCents: preview.window?.openingBalanceCents ?? null,
      closingBalanceCents: preview.window?.closingBalanceCents ?? null,
      windowPrincipalCents: preview.window?.principalCents ?? null,
      windowInterestCents: preview.window?.interestCents ?? null,
      interest1098Cents: preview.trueUp?.interest1098Cents ?? null,
      trueUpAdjustmentCents: preview.trueUp?.adjustmentCents ?? null,
      excessAsPrincipal: context.excessAsPrincipal,
      ...(context.escrow ? {
        escrowMode: context.escrow.mode as 'FIXED_MONTHLY' | 'PER_PAYMENT_OVERRIDE',
        scheduledEscrowCents: context.escrow.scheduledEscrowCents,
        escrowCategoryId: rule.escrowCategoryId,
      } : {}),
      ...(context.fixedSplits ? { fixedSplits: context.fixedSplits } : {}),
    },
    rows,
  }
}

/**
 * Owner-entered fixed splits for recompute: the sealed meta copy when
 * present, else derived from the stored (post-true-up) lines with the
 * true-up adjustment reversed on the last row.
 */
function fixedSplitsForPayload(payload: DebtSplitPayload): FixedPaymentSplitInput[] | undefined {
  if (payload.meta.fixedSplits) return payload.meta.fixedSplits
  if (payload.meta.mode !== 'FIXED') return undefined
  const adjustment = payload.meta.trueUpAdjustmentCents ?? 0
  const trueUpRowId = [...payload.rows].sort((a, b) => a.date.localeCompare(b.date) || a.transactionId.localeCompare(b.transactionId)).at(-1)?.transactionId
  return payload.rows.map((row) => {
    const principal = -row.lines.filter((l) => l.kind === 'PRINCIPAL').reduce((sum, l) => sum + l.amountCents, 0)
    const interest = -row.lines.filter((l) => l.kind === 'INTEREST').reduce((sum, l) => sum + l.amountCents, 0)
    // The 1098 true-up never touches escrow, so stored escrow lines re-derive directly.
    const escrow = -row.lines.filter((l) => l.kind === 'ESCROW').reduce((sum, l) => sum + l.amountCents, 0)
    const isLast = row.transactionId === trueUpRowId
    return {
      transactionId: row.transactionId,
      principalCents: principal + (isLast ? adjustment : 0),
      interestCents: interest - (isLast ? adjustment : 0),
      escrowCents: escrow,
    }
  })
}

/** Recompute the preview in-tx and require it to reproduce the payload exactly. */
async function verifiedLines(
  tx: Prisma.TransactionClient,
  userId: string,
  payload: DebtSplitPayload,
): Promise<Map<string, DebtSplitRow>> {
  let context: Awaited<ReturnType<typeof previewForDebt>>
  try {
    context = await previewForDebt(tx, userId, payload.debtId, {
      excessAsPrincipal: payload.meta.excessAsPrincipal,
      fixedSplits: fixedSplitsForPayload(payload),
    })
  } catch (error) {
    if (error instanceof DebtSplitError) throw staleBatch()
    throw error
  }
  const fresh = canonicalLines(context.preview.lines)
  const stored = payloadCanonicalLines(payload)
  if (JSON.stringify(fresh) !== JSON.stringify(stored)) throw staleBatch()

  const currentById = new Map(context.matched.map((txRow) => [txRow.id, txRow]))
  for (const row of payload.rows) {
    const current = currentById.get(row.transactionId)
    if (!current) throw staleBatch()
    const fingerprint = hashCanonical([
      current.id, current.accountId, current.updatedAt.toISOString(), current.date.toISOString(),
      current.amount.toFixed(2), current.description, current.splitRevision,
    ])
    if (fingerprint !== row.fingerprint || current.splitRevision !== row.splitRevision) throw staleBatch()
  }
  return new Map(payload.rows.map((row) => [row.transactionId, row]))
}

export function debtSplitBatches() {
  async function propose(userId: string, input: DebtSplitProposalInput) {
    const parsed = debtSplitProposalInput.safeParse(input)
    if (!parsed.success) throw new DebtSplitError(400, 'Provide a request ID and a debt ID.')
    const { debtId, excessAsPrincipal, fixedSplits } = parsed.data
    const requestId = parsed.data.requestId.toLowerCase()
    const where = { userId_requestId: { userId, requestId } }

    const replay = (record: DebtSplitBatch, requestHash: string, now: Date) => {
      if (record.purgeAt <= now) throw retiredRequest()
      if (record.requestHash !== requestHash) {
        throw new DebtSplitError(409, 'This request ID was already used for a different proposal.')
      }
      readDebtSplitPayload(record)
      return summary(record, now)
    }

    async function existingRequest(tx: Prisma.TransactionClient, requestHash: string) {
      const existing = await tx.debtSplitBatch.findUnique({ where })
      if (existing) return replay(existing, requestHash, new Date())
      if (await tx.retiredDebtSplitBatchRequest.findUnique({ where, select: { requestId: true } })) {
        throw retiredRequest()
      }
      return null
    }

    try {
      return await atomic(async (tx) => {
        const now = new Date()
        const context = await previewForDebt(tx, userId, debtId, { excessAsPrincipal, fixedSplits })
        const requestHash = hashCanonical({
          debtId,
          excessAsPrincipal: context.excessAsPrincipal,
          fixedSplits: (fixedSplits ?? []).map((f) => `${f.transactionId}|${f.principalCents}|${f.interestCents}|${f.escrowCents ?? 0}`).sort(),
          lines: canonicalLines(context.preview.lines),
        })
        const existing = await existingRequest(tx, requestHash)
        if (existing) return existing
        const count = await tx.debtSplitBatch.count({
          where: { userId, createdAt: { gt: new Date(now.getTime() - QUOTA_WINDOW_MS) } },
        })
        if (count >= QUOTA) throw new DebtSplitError(409, 'Too many debt-split proposals in the last 24 hours. Try again later.')

        const payload = await buildPayload(tx, context)
        if (!payload.rows.length) throw new DebtSplitError(400, 'No matched payments to split.')
        if (Buffer.byteLength(JSON.stringify(payload)) > MAX_PAYLOAD_BYTES) {
          throw new DebtSplitError(400, 'The review is too large. Narrow the rule matchers.')
        }
        const id = randomUUID()
        const expiresAt = new Date(now.getTime() + DEBT_SPLIT_LIFETIME_MS)
        const data = {
          id,
          userId,
          debtId,
          requestId,
          requestHash,
          payloadVersion: payload.version,
          reviewVersion: sealDebtSplitPayload(id, payload),
          payload,
          selectedCount: payload.selectedCount,
          changedCount: payload.rows.length,
          createdAt: now,
          expiresAt,
          purgeAt: purgeDeadline('PENDING', expiresAt),
        }
        readDebtSplitPayload(data)
        return summary(await tx.debtSplitBatch.create({ data }), now)
      })
    } catch (error) {
      if (code(error) === 'P2002') {
        // Concurrent identical request won the race; return its receipt.
        return atomic(async (tx) => {
          const context = await previewForDebt(tx, userId, debtId, { excessAsPrincipal, fixedSplits })
          const requestHash = hashCanonical({
            debtId,
            excessAsPrincipal: context.excessAsPrincipal,
            fixedSplits: (fixedSplits ?? []).map((f) => `${f.transactionId}|${f.principalCents}|${f.interestCents}|${f.escrowCents ?? 0}`).sort(),
            lines: canonicalLines(context.preview.lines),
          })
          const existing = await tx.debtSplitBatch.findUnique({ where })
          if (!existing) throw error
          return replay(existing, requestHash, new Date())
        })
      }
      throw error
    }
  }

  async function owned(userId: string, id: string, now: Date) {
    const record = await prisma.debtSplitBatch.findUnique({
      where: { id, userId, purgeAt: { gt: now } },
    })
    if (!record) throw batchNotFound()
    return record
  }

  async function status(userId: string, id: string) {
    const now = new Date()
    const record = await owned(userId, id, now)
    readDebtSplitPayload(record)
    return summary(record, now)
  }

  async function review(userId: string, id: string) {
    return atomic(async (tx) => {
      const now = new Date()
      const record = await tx.debtSplitBatch.findUnique({ where: { id, userId, purgeAt: { gt: now } } })
      if (!record) throw batchNotFound()
      const payload = readDebtSplitPayload(record)
      // A sealed review cannot be redacted in place or presented as a different assignment.
      const ids = payload.rows.flatMap(row => row.lines.map(line => line.workspaceId))
      const owned = await ownedProjectIdSet(tx, userId, ids)
      if (ids.some(id => id != null && !owned.has(id))) throw batchNotFound()
      const result = summary(record, now)
      let isStale = false
      if (result.status === 'pending') {
        try {
          await verifiedLines(tx, userId, payload)
        } catch (error) {
          if (!(error instanceof DebtSplitError) || error.status !== 409) throw error
          isStale = true
        }
      }
      return { summary: result, reviewVersion: record.reviewVersion, payload, isStale }
    })
  }

  async function resolve(userId: string, id: string, reviewVersion: string, action: 'apply' | 'discard') {
    return atomic(async (tx) => {
      const now = new Date()
      const record = await tx.debtSplitBatch.findUnique({ where: { id, userId, purgeAt: { gt: now } } })
      if (!record) throw batchNotFound()
      if (record.reviewVersion !== reviewVersion) {
        throw new DebtSplitError(409, 'The review version does not match. Reload the review.')
      }
      const payload = readDebtSplitPayload(record)
      const target = action === 'apply' ? 'APPLIED' : 'DISCARDED'
      if (record.state === target) return summary(record, now)
      if (record.state !== 'PENDING') throw new DebtSplitError(409, 'This proposal has already been resolved.')
      if (now >= record.expiresAt) throw new DebtSplitError(410, 'This proposal expired. Nothing was applied.')

      const verified = action === 'apply' ? await verifiedLines(tx, userId, payload) : null

      const resolvedAt = new Date()
      if (resolvedAt >= record.expiresAt) throw new DebtSplitError(410, 'This proposal expired. Nothing was applied.')
      const claim = await tx.debtSplitBatch.updateMany({
        where: { id, userId, state: 'PENDING', reviewVersion, expiresAt: { gt: resolvedAt } },
        data: { state: target, resolvedAt, resolvedByUserId: userId, purgeAt: purgeDeadline(target, resolvedAt) },
      })
      if (claim.count !== 1) throw new DebtSplitError(409, 'The proposal changed. Reload the review.')

      if (verified) {
        for (const row of payload.rows) {
          const state = await setTransactionSplitsInTx(tx, userId, row.transactionId, {
            expectedSplitRevision: row.splitRevision,
            idempotencyKey: id,
            lines: row.lines.map((line) => ({
              amountCents: line.amountCents,
              categoryId: line.categoryId,
              workspaceId: line.workspaceId,
              debtId: line.debtId,
            })),
          })
          // PITI linkage (R3): every applied ESCROW line gains its cascading
          // CONTRIBUTION entry in this same transaction — claim-once above
          // plus the unique sourceSplitId keep replays from double-writing.
          const escrowLines = row.lines.filter((line) => line.kind === 'ESCROW')
          if (escrowLines.length && typeof tx.escrowEntry?.create === 'function') {
            const used = new Set<string>()
            for (const line of escrowLines) {
              const split = state.splits.find((candidate) =>
                !used.has(candidate.id) &&
                candidate.categoryId === line.categoryId &&
                candidate.debtId === payload.debtId &&
                candidate.amountCents === line.amountCents)
              if (!split) throw staleBatch()
              used.add(split.id)
              await recordSplitContributions(tx, userId, {
                debtId: payload.debtId,
                workspaceId: split.workspaceId,
                date: row.date.slice(0, 10),
                currency: row.currency,
                contributions: [{ sourceSplitId: split.id, amountCents: -split.amountCents }],
              })
            }
          }
        }
      }
      return summary({ ...record, state: target, resolvedAt }, resolvedAt)
    })
  }

  async function retireDue() {
    const cutoff = new Date()
    return atomic(async (tx) => {
      const due = await tx.debtSplitBatch.findMany({
        where: { purgeAt: { lte: cutoff } },
        orderBy: [{ purgeAt: 'asc' }, { id: 'asc' }],
        select: { id: true, userId: true, requestId: true },
        take: RETIRE_BATCH_SIZE,
      })
      if (!due.length) return { retired: 0, mayHaveMore: false }
      const removed = await tx.debtSplitBatch.deleteMany({
        where: { id: { in: due.map((row) => row.id) }, purgeAt: { lte: cutoff } },
      })
      if (removed.count !== due.length) throw new Error('Could not retire the complete batch.')
      await tx.retiredDebtSplitBatchRequest.createMany({
        data: due.map((row) => ({ userId: row.userId, requestId: row.requestId })),
      })
      return { retired: removed.count, mayHaveMore: due.length === RETIRE_BATCH_SIZE }
    })
  }

  async function eraseOwner(userId: string) {
    if (!userId || userId.trim() !== userId) throw new Error('Expected an exact owner ID.')
    return atomic(async (tx) => {
      const snapshots = await tx.debtSplitBatch.deleteMany({ where: { userId } })
      const markers = await tx.retiredDebtSplitBatchRequest.deleteMany({ where: { userId } })
      if (await tx.debtSplitBatch.count({ where: { userId } }) || await tx.retiredDebtSplitBatchRequest.count({ where: { userId } })) {
        throw new Error('Could not verify debt-split batch erasure.')
      }
      return { snapshots: snapshots.count, markers: markers.count }
    })
  }

  return { propose, status, review, resolve, retireDue, eraseOwner }
}

export const debtSplitBatchIdSchema = debtSplitBatchId
