import { z } from 'zod'
import { badRequest, ok } from '@/lib/api-response'
import { financialStatements } from '@/lib/financial-statements/service'
import { statementsRoute } from '../../_lib'
import { withProjectId } from '@/lib/project-fields'

const ParamsSchema = z.object({ setId: z.string().min(1).max(128) })

export const GET = statementsRoute(async ({ userId, params }) => {
  const parsed = ParamsSchema.safeParse(params)
  if (!parsed.success) return badRequest('Invalid set ID.')
  const result = await financialStatements.previewStatements(userId, parsed.data.setId)
  // Live DTOs gain the canonical spelling; the snapshot-shaped `preview`
  // object passes through untouched so stored hashes stay stable.
  const response = ok({
    ...result,
    set: { ...result.set, personalProjectIds: result.set.personalWorkspaceIds },
    debts: result.debts.map(withProjectId),
    items: result.items.map(withProjectId),
    improvementSuggestions: result.improvementSuggestions.map(withProjectId),
  })
  response.headers.set('Cache-Control', 'private, no-store')
  return response
})
