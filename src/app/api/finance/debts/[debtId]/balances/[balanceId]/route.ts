import { z } from 'zod'
import { badRequest, ok } from '@/lib/api-response'
import { financialStatements } from '@/lib/financial-statements/service'
import { statementsRoute } from '../../../../statements/_lib'

const ParamsSchema = z.object({ debtId: z.string().min(1).max(128), balanceId: z.string().min(1).max(128) })

export const DELETE = statementsRoute(async ({ userId, params }) => {
  const parsed = ParamsSchema.safeParse(params)
  if (!parsed.success) return badRequest('Invalid balance ID.')
  return ok(await financialStatements.deleteDebtBalance(userId, parsed.data.debtId, parsed.data.balanceId))
})
