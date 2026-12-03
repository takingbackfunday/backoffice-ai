import { z } from 'zod'
import { badRequest, ok } from '@/lib/api-response'
import { financialStatements } from '@/lib/financial-statements/service'
import { statementsRoute } from '../../_lib'

const ParamsSchema = z.object({ setId: z.string().min(1).max(128) })

export const GET = statementsRoute(async ({ userId, params }) => {
  const parsed = ParamsSchema.safeParse(params)
  if (!parsed.success) return badRequest('Invalid set ID.')
  return ok(await financialStatements.listSnapshots(userId, parsed.data.setId))
})
