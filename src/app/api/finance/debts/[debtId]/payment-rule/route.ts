import { z } from 'zod'
import { authedRoute } from '@/lib/api-handler'
import { notFound, ok } from '@/lib/api-response'
import { ledgerSplitsEnabled } from '@/lib/ledger/splits-config'
import { deletePaymentRule, getPaymentRule, upsertPaymentRule } from '@/lib/debts/service'
import { debtSplitErrorResponse } from '@/lib/debts/http-errors'

const ParamsSchema = z.object({ debtId: z.string().min(1).max(128) })

const RuleBodySchema = z.strictObject({
  matchAccountId: z.string().min(1).max(128).nullable().optional(),
  matchPayeeId: z.string().min(1).max(128).nullable().optional(),
  matchDescription: z.string().trim().max(200).nullable().optional(),
  scheduledPaymentCents: z.number().int().positive().max(1_000_000_000_000),
  principalCategoryId: z.string().min(1).max(128),
  interestCategoryId: z.string().min(1).max(128),
  workspaceId: z.string().min(1).max(128).nullable().optional(),
  isActive: z.boolean().optional(),
})

export const GET = authedRoute<{ debtId: string }>({
  paramsSchema: ParamsSchema,
  handler: async ({ userId, params }) => {
    if (!ledgerSplitsEnabled()) return notFound()
    try {
      return ok({ rule: await getPaymentRule(userId, params.debtId) })
    } catch (err) {
      const mapped = debtSplitErrorResponse(err)
      if (mapped) return mapped
      throw err
    }
  },
})

export const PUT = authedRoute<{ debtId: string }, z.infer<typeof RuleBodySchema>>({
  paramsSchema: ParamsSchema,
  bodySchema: RuleBodySchema,
  handler: async ({ userId, params, body }) => {
    if (!ledgerSplitsEnabled()) return notFound()
    try {
      return ok(await upsertPaymentRule(userId, params.debtId, body))
    } catch (err) {
      const mapped = debtSplitErrorResponse(err)
      if (mapped) return mapped
      throw err
    }
  },
})

export const DELETE = authedRoute<{ debtId: string }>({
  paramsSchema: ParamsSchema,
  handler: async ({ userId, params }) => {
    if (!ledgerSplitsEnabled()) return notFound()
    try {
      return ok(await deletePaymentRule(userId, params.debtId))
    } catch (err) {
      const mapped = debtSplitErrorResponse(err)
      if (mapped) return mapped
      throw err
    }
  },
})
