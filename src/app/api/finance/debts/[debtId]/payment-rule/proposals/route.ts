import { z } from 'zod'
import { authedRoute } from '@/lib/api-handler'
import { notFound, ok } from '@/lib/api-response'
import { ledgerSplitsEnabled } from '@/lib/ledger/splits-config'
import { debtSplitBatchStore } from '@/lib/debts/batch-server'
import { debtSplitErrorResponse } from '@/lib/debts/http-errors'

const ParamsSchema = z.object({ debtId: z.string().min(1).max(128) })
const BodySchema = z.strictObject({
  requestId: z.string().uuid(),
  excessAsPrincipal: z.boolean().optional(),
  /** Owner-entered fixed splits (FIXED mode); must cover every matched payment exactly. */
  fixedSplits: z.array(z.strictObject({
    transactionId: z.string().min(1).max(128),
    principalCents: z.number().int().min(0).max(1_000_000_000_000),
    interestCents: z.number().int().min(0).max(1_000_000_000_000),
    escrowCents: z.number().int().min(0).max(1_000_000_000_000).optional(),
  })).min(1).max(200).optional(),
})

/** Preview from the rule (+ anchors, or owner-entered fixed splits) and store a split proposal (writes no ledger rows). */
export const POST = authedRoute<{ debtId: string }, z.infer<typeof BodySchema>>({
  paramsSchema: ParamsSchema,
  bodySchema: BodySchema,
  handler: async ({ userId, params, body }) => {
    if (!ledgerSplitsEnabled()) return notFound()
    try {
      const receipt = await debtSplitBatchStore.propose(userId, {
        requestId: body.requestId,
        debtId: params.debtId,
        excessAsPrincipal: body.excessAsPrincipal,
        fixedSplits: body.fixedSplits,
      })
      return ok(receipt)
    } catch (err) {
      const mapped = debtSplitErrorResponse(err)
      if (mapped) return mapped
      throw err
    }
  },
})
