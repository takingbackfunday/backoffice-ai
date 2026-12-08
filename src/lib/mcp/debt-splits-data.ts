/**
 * MCP debt payment-split tools (SDD §3.10, §5) — `preview_debt_payment_splits`
 * (read) and `propose_debt_payment_splits` (stored intent) register with the
 * ledger-splits flag; `get_debt_payment_split_batch` /
 * `resolve_debt_payment_split_batch` additionally require
 * `MCP_DIRECT_APPROVAL_ENABLED=1`, mirroring bulk-allocation batches.
 * Proposals write no ledger rows; applying one goes through the shared
 * split core with per-payment CAS.
 */
import { z } from 'zod/v4'
import { centsToString } from '@/lib/tax-close/types'
import { debtSplitBatchStore } from '@/lib/debts/batch-server'
import { previewForDebt } from '@/lib/debts/service'
import { prisma } from '@/lib/prisma'
import { id } from './finance-data'

const fixedSplitsField = z.array(z.strictObject({
  transactionId: id,
  principalCents: z.number().int().min(0).max(1_000_000_000_000),
  interestCents: z.number().int().min(0).max(1_000_000_000_000),
})).min(1).max(200).optional()
  .describe('Owner-entered fixed splits (positive magnitude cents per payment, must sum to each payment). When supplied the preview/proposal runs in FIXED mode instead of anchored.')

export const previewDebtPaymentSplitsSchema = z.strictObject({
  debtId: id,
  excessAsPrincipal: z.boolean().optional(),
  fixedSplits: fixedSplitsField,
})

export const proposeDebtPaymentSplitsSchema = z.strictObject({
  requestId: z.uuid().describe('Caller-generated UUID. Reuse for retries of this exact request.'),
  debtId: id,
  excessAsPrincipal: z.boolean().optional(),
  fixedSplits: fixedSplitsField,
})

export const getDebtPaymentSplitBatchSchema = z.strictObject({ batchId: z.uuid() })

export const resolveDebtPaymentSplitBatchSchema = z.strictObject({
  batchId: z.uuid(),
  reviewVersion: z.string().regex(/^[a-f0-9]{64}$/),
  action: z.enum(['apply', 'discard']),
})

export async function previewDebtPaymentSplitsTool(
  userId: string,
  input: z.output<typeof previewDebtPaymentSplitsSchema>,
) {
  const { debt, preview } = await previewForDebt(prisma, userId, input.debtId, {
    excessAsPrincipal: input.excessAsPrincipal,
    fixedSplits: input.fixedSplits,
  })
  return {
    debtId: debt.id,
    debtLabel: debt.creditor,
    mode: preview.mode,
    window: preview.window ? {
      anchorFromDate: preview.window.anchorFromDate,
      anchorToDate: preview.window.anchorToDate,
      openingBalance: centsToString(preview.window.openingBalanceCents),
      closingBalance: centsToString(preview.window.closingBalanceCents),
      principal: centsToString(preview.window.principalCents),
      payments: centsToString(preview.window.paymentsCents),
      interest: centsToString(preview.window.interestCents),
    } : null,
    payments: preview.payments.map((p) => ({
      transactionId: p.transactionId,
      date: p.date,
      amount: centsToString(p.amountCents),
      principal: centsToString(p.principalCents),
      interest: centsToString(p.interestCents),
      flags: p.flags,
    })),
    trueUp: preview.trueUp ? {
      interest1098: centsToString(preview.trueUp.interest1098Cents),
      adjustment: centsToString(preview.trueUp.adjustmentCents),
      appliedToTransactionId: preview.trueUp.appliedToTransactionId,
    } : null,
    totals: {
      principal: centsToString(preview.totals.principalCents),
      interest: centsToString(preview.totals.interestCents),
      payments: centsToString(preview.totals.paymentsCents),
    },
  }
}

export async function proposeDebtPaymentSplitsTool(
  userId: string,
  input: z.output<typeof proposeDebtPaymentSplitsSchema>,
) {
  return debtSplitBatchStore.propose(userId, input)
}

export async function getDebtPaymentSplitBatchTool(
  userId: string,
  input: z.output<typeof getDebtPaymentSplitBatchSchema>,
) {
  const reviewed = await debtSplitBatchStore.review(userId, input.batchId)
  return {
    summary: reviewed.summary,
    reviewVersion: reviewed.reviewVersion,
    isStale: reviewed.isStale,
    debtLabel: reviewed.payload.debtLabel,
    meta: reviewed.payload.meta,
    rows: reviewed.payload.rows.map((row) => ({
      transactionId: row.transactionId,
      date: row.date.slice(0, 10),
      amount: row.amount,
      description: row.description,
      odd: row.odd,
      lines: row.lines.map((line) => ({
        kind: line.kind,
        amount: centsToString(line.amountCents),
        categoryName: line.categoryName,
        projectName: line.projectName,
      })),
    })),
  }
}

export async function resolveDebtPaymentSplitBatchTool(
  userId: string,
  input: z.output<typeof resolveDebtPaymentSplitBatchSchema>,
) {
  return debtSplitBatchStore.resolve(userId, input.batchId, input.reviewVersion, input.action)
}
