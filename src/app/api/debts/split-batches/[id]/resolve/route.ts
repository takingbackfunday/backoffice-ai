import { z } from 'zod'
import { authedRoute } from '@/lib/api-handler'
import { notFound, ok } from '@/lib/api-response'
import { ledgerSplitsEnabled } from '@/lib/ledger/splits-config'
import { debtSplitBatchStore } from '@/lib/debts/batch-server'
import { debtSplitErrorResponse } from '@/lib/debts/http-errors'
const ParamsSchema = z.object({ id: z.string().uuid() })
const BodySchema = z.strictObject({
  reviewVersion: z.string().regex(/^[a-f0-9]{64}$/),
  action: z.enum(['apply', 'discard']),
})

export const POST = authedRoute<{ id: string }, z.infer<typeof BodySchema>>({
  paramsSchema: ParamsSchema,
  bodySchema: BodySchema,
  handler: async ({ userId, params, body }) => {
    if (!ledgerSplitsEnabled()) return notFound()
    try {
      return ok(await debtSplitBatchStore.resolve(userId, params.id, body.reviewVersion, body.action))
    } catch (err) {
      const mapped = debtSplitErrorResponse(err)
      if (mapped) return mapped
      throw err
    }
  },
})
