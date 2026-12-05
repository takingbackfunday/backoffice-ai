import { z } from 'zod'
import { badRequest, ok } from '@/lib/api-response'
import { financialStatements } from '@/lib/financial-statements/service'
import { statementsRoute } from '../../_lib'
import { periodLocksEnabled } from '@/lib/period-locks/guard'

const ParamsSchema = z.object({ setId: z.string().min(1).max(128) })

export const GET = statementsRoute(async ({ userId, params }) => {
  const parsed = ParamsSchema.safeParse(params)
  if (!parsed.success) return badRequest('Invalid set ID.')
  const response = ok({ ...await financialStatements.issuePreview(userId, parsed.data.setId), periodLockAvailable: periodLocksEnabled() })
  response.headers.set('Cache-Control', 'private, no-store')
  return response
})
