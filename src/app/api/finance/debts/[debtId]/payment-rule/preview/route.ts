import { z } from 'zod'
import { authedRoute } from '@/lib/api-handler'
import { notFound, ok } from '@/lib/api-response'
import { ledgerSplitsEnabled } from '@/lib/ledger/splits-config'
import { prisma } from '@/lib/prisma'
import { centsFromDecimal } from '@/lib/tax-close/types'
import { listMatchedDebtPayments, previewForDebt } from '@/lib/debts/service'
import { debtSplitErrorResponse } from '@/lib/debts/http-errors'

const ParamsSchema = z.object({ debtId: z.string().min(1).max(128) })
const BodySchema = z.strictObject({
  excessAsPrincipal: z.boolean().optional(),
  fixedSplits: z.array(z.strictObject({
    transactionId: z.string().min(1).max(128),
    principalCents: z.number().int().min(0).max(1_000_000_000_000),
    interestCents: z.number().int().min(0).max(1_000_000_000_000),
    escrowCents: z.number().int().min(0).max(1_000_000_000_000).optional(),
  })).min(1).max(200).optional(),
  /** Return the matched payments only (fixed-split entry list); skips the preview math. */
  matchedOnly: z.boolean().optional(),
})

/** Read-only preview (anchored or owner-entered fixed): writes nothing, stores nothing. */
export const POST = authedRoute<{ debtId: string }, z.infer<typeof BodySchema>>({
  paramsSchema: ParamsSchema,
  bodySchema: BodySchema,
  handler: async ({ userId, params, body }) => {
    if (!ledgerSplitsEnabled()) return notFound()
    try {
      const dateOf = (d: Date) => d.toISOString().slice(0, 10)
      if (body.matchedOnly) {
        const { matched } = await listMatchedDebtPayments(prisma, userId, params.debtId)
        return ok({
          matched: matched.map((tx) => ({
            transactionId: tx.id,
            date: dateOf(tx.date),
            amountCents: centsFromDecimal(tx.amount),
            amount: tx.amount.toFixed(2),
            description: tx.description,
          })),
        })
      }
      const { debt, preview } = await previewForDebt(prisma, userId, params.debtId, {
        excessAsPrincipal: body.excessAsPrincipal,
        fixedSplits: body.fixedSplits,
      })
      return ok({
        debtId: debt.id,
        debtLabel: debt.creditor,
        mode: preview.mode,
        window: preview.window,
        payments: preview.payments,
        trueUp: preview.trueUp,
        totals: preview.totals,
      })
    } catch (err) {
      const mapped = debtSplitErrorResponse(err)
      if (mapped) return mapped
      throw err
    }
  },
})
