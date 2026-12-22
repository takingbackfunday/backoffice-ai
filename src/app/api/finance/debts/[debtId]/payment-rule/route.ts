import { z } from 'zod'
import { auth } from '@clerk/nextjs/server'
import { authedRoute } from '@/lib/api-handler'
import { notFound, ok, unauthorized } from '@/lib/api-response'
import { checkAttendedRequest, isBrowserSessionRequest } from '@/lib/attended-request'
import { ledgerSplitsEnabled } from '@/lib/ledger/splits-config'
import { deletePaymentRule, getPaymentRule, upsertPaymentRule } from '@/lib/debts/service'
import { debtSplitErrorResponse } from '@/lib/debts/http-errors'
import { withProjectAlias, withProjectId } from '@/lib/project-fields'

const ParamsSchema = z.object({ debtId: z.string().min(1).max(128) })

const RuleBodySchema = withProjectAlias(z.strictObject({
  matchAccountId: z.string().min(1).max(128).nullable().optional(),
  matchPayeeId: z.string().min(1).max(128).nullable().optional(),
  matchDescription: z.string().trim().max(200).nullable().optional(),
  scheduledPaymentCents: z.number().int().positive().max(1_000_000_000_000),
  principalCategoryId: z.string().min(1).max(128),
  interestCategoryId: z.string().min(1).max(128),
  workspaceId: z.string().min(1).max(128).nullable().optional(),
  isActive: z.boolean().optional(),
  // PITI escrow config (R3). Touching any of these makes the PUT attended
  // (browser session + same origin) — escrow config is human-only (SDD §5).
  escrowMode: z.enum(['NONE', 'FIXED_MONTHLY', 'PER_PAYMENT_OVERRIDE']).optional(),
  scheduledEscrowCents: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
  escrowCategoryId: z.string().min(1).max(128).nullable().optional(),
}))

export const GET = authedRoute<{ debtId: string }>({
  paramsSchema: ParamsSchema,
  handler: async ({ userId, params }) => {
    if (!ledgerSplitsEnabled()) return notFound()
    try {
      const rule = await getPaymentRule(userId, params.debtId)
      return ok({ rule: rule ? withProjectId(rule) : null })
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
  handler: async ({ userId, params, body, request }) => {
    if (!ledgerSplitsEnabled()) return notFound()
    const touchesEscrow = body.escrowMode !== undefined || body.scheduledEscrowCents !== undefined || body.escrowCategoryId !== undefined
    if (touchesEscrow) {
      if (!isBrowserSessionRequest(request)) return unauthorized()
      const { sessionId } = await auth({ acceptsToken: 'session_token' })
      if (!sessionId) return unauthorized()
      const refusal = checkAttendedRequest(request, sessionId)
      if (refusal) return refusal
    }
    try {
      return ok(withProjectId(await upsertPaymentRule(userId, params.debtId, body)))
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
