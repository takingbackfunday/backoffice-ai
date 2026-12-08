import { z } from 'zod'
import { authedRoute } from '@/lib/api-handler'
import { notFound, ok } from '@/lib/api-response'
import { ledgerSplitsEnabled } from '@/lib/ledger/splits-config'
import { debtSplitBatchStore } from '@/lib/debts/batch-server'
import { debtSplitErrorResponse } from '@/lib/debts/http-errors'

const ParamsSchema = z.object({ id: z.string().uuid() })

export const GET = authedRoute<{ id: string }>({
  paramsSchema: ParamsSchema,
  handler: async ({ userId, params }) => {
    if (!ledgerSplitsEnabled()) return notFound()
    try {
      return ok(await debtSplitBatchStore.review(userId, params.id))
    } catch (err) {
      const mapped = debtSplitErrorResponse(err)
      if (mapped) return mapped
      throw err
    }
  },
})
