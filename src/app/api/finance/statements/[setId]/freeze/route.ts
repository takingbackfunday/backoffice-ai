import { z } from 'zod'
import { badRequest, created } from '@/lib/api-response'
import { financialStatements } from '@/lib/financial-statements/service'
import { statementsRoute } from '../../_lib'

const ParamsSchema = z.object({ setId: z.string().min(1).max(128) })

export const POST = statementsRoute(async ({ userId, params }) => {
  const parsed = ParamsSchema.safeParse(params)
  if (!parsed.success) return badRequest('Invalid set ID.')
  return created(await financialStatements.freezeStatements(userId, parsed.data.setId, { createdByUserId: userId }))
})
