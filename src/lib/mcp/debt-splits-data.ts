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
import { escrow } from '@/lib/debts/escrow-server'
import { prisma } from '@/lib/prisma'
import { id } from './finance-data'

const fixedSplitsField = z.array(z.strictObject({
  transactionId: id,
  principalCents: z.number().int().min(0).max(1_000_000_000_000),
  interestCents: z.number().int().min(0).max(1_000_000_000_000),
  escrowCents: z.number().int().min(0).max(1_000_000_000_000).optional(),
})).min(1).max(200).optional()
  .describe('Owner-entered fixed splits (positive magnitude cents per payment, must sum to each payment). When supplied the preview/proposal runs in FIXED mode instead of anchored. escrowCents is the PITI escrow portion and requires the rule to configure escrow.')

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

export const getEscrowRollforwardSchema = z.strictObject({
  debtId: id,
  taxYear: z.number().int().min(1900).max(2100),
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
      escrow: centsToString(preview.window.escrowCents),
    } : null,
    payments: preview.payments.map((p) => ({
      transactionId: p.transactionId,
      date: p.date,
      amount: centsToString(p.amountCents),
      principal: centsToString(p.principalCents),
      interest: centsToString(p.interestCents),
      escrow: centsToString(p.escrowCents),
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
      escrow: centsToString(preview.totals.escrowCents),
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

/**
 * Calendar-year escrow roll-forward for one owned debt (R3, read-only):
 * opening + increases − disbursements − refunds ± adjustments = closing.
 * Recording entries stays app-only; split-linked contributions already in
 * the ledger are included.
 */
export async function getEscrowRollforwardTool(
  userId: string,
  input: z.output<typeof getEscrowRollforwardSchema>,
) {
  const roll = await escrow.getEscrowRollforward(userId, input.debtId, input.taxYear)
  return {
    debtId: roll.debtId,
    debtLabel: roll.debtLabel,
    taxYear: roll.taxYear,
    currency: roll.currency,
    workspaceId: roll.workspaceId,
    opening: centsToString(roll.openingCents),
    increases: centsToString(roll.increasesCents),
    disbursements: centsToString(roll.disbursementsCents),
    refunds: centsToString(roll.refundsCents),
    adjustments: centsToString(roll.adjustmentsCents),
    closing: centsToString(roll.closingCents),
    disbursementsByKind: {
      tax: centsToString(roll.disbursementsByKind.TAX_DISBURSEMENT),
      insurance: centsToString(roll.disbursementsByKind.INSURANCE_DISBURSEMENT),
      pmi: centsToString(roll.disbursementsByKind.PMI_DISBURSEMENT),
      hoa: centsToString(roll.disbursementsByKind.HOA_DISBURSEMENT),
      other: centsToString(roll.disbursementsByKind.OTHER_DISBURSEMENT),
    },
    negativeClosing: roll.negativeClosing,
    entryCount: roll.entryCount,
    anchor: roll.latestAnchorComparison ? {
      date: roll.latestAnchorComparison.date,
      servicerBalance: centsToString(roll.latestAnchorComparison.servicerBalanceCents),
      computedBalance: centsToString(roll.latestAnchorComparison.computedBalanceCents),
      mismatch: centsToString(roll.latestAnchorComparison.mismatchCents),
      matches: roll.latestAnchorComparison.matches,
    } : null,
    anchorComparisons: roll.anchorComparisons.map(comparison => ({
      date: comparison.date,
      servicerBalance: centsToString(comparison.servicerBalanceCents),
      computedBalance: centsToString(comparison.computedBalanceCents),
      mismatch: centsToString(comparison.mismatchCents),
      matches: comparison.matches,
    })),
  }
}

export async function resolveDebtPaymentSplitBatchTool(
  userId: string,
  input: z.output<typeof resolveDebtPaymentSplitBatchSchema>,
) {
  return debtSplitBatchStore.resolve(userId, input.batchId, input.reviewVersion, input.action)
}
