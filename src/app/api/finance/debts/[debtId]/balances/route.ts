import { z } from 'zod'
import { badRequest, created } from '@/lib/api-response'
import { financialStatements } from '@/lib/financial-statements/service'
import { readJsonBody, statementsRoute } from '../../../statements/_lib'

const ParamsSchema = z.object({ debtId: z.string().min(1).max(128) })

const BalanceBodySchema = z.strictObject({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  balanceCents: z.number().int().min(0).max(1_000_000_000_000),
  evidence: z.string().max(500).nullable().optional(),
})

export const POST = statementsRoute(async ({ userId, params, request }) => {
  const parsedParams = ParamsSchema.safeParse(params)
  if (!parsedParams.success) return badRequest('Invalid debt ID.')
  const parsed = BalanceBodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest(parsed.error.issues.map(issue => issue.message).join('; '))
  return created(await financialStatements.createDebtBalance(userId, parsedParams.data.debtId, parsed.data))
})
