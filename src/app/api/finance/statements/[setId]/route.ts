import { z } from 'zod'
import { badRequest, ok } from '@/lib/api-response'
import { financialStatements } from '@/lib/financial-statements/service'
import { readJsonBody, statementsRoute } from '../_lib'
import { withPersonalProjectIds, withProjectAlias } from '@/lib/project-fields'

const ParamsSchema = z.object({ setId: z.string().min(1).max(128) })

const PatchBodySchema = withProjectAlias(z.strictObject({
  entityName: z.string().trim().min(1).max(200).optional(),
  basis: z.enum(['CASH']).optional(),
  fiscalYear: z.number().int().min(2000).max(2100).optional(),
  asOfDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  accountIds: z.array(z.string().min(1).max(128)).min(1).max(200).optional(),
  personalWorkspaceIds: z.array(z.string().min(1).max(128)).max(200).optional(),
  comparatives: z.array(z.enum(['PRIOR_YTD', 'PRIOR_FY'])).max(2).optional(),
  includeDepreciation: z.boolean().optional(),
}))

export const GET = statementsRoute(async ({ userId, params }) => {
  const parsed = ParamsSchema.safeParse(params)
  if (!parsed.success) return badRequest('Invalid set ID.')
  return ok(withPersonalProjectIds(await financialStatements.getSet(userId, parsed.data.setId)))
})

export const PATCH = statementsRoute(async ({ userId, params, request }) => {
  const parsedParams = ParamsSchema.safeParse(params)
  if (!parsedParams.success) return badRequest('Invalid set ID.')
  const parsed = PatchBodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest(parsed.error.issues.map(issue => issue.message).join('; '))
  if (Object.keys(parsed.data).length === 0) return badRequest('Provide at least one change.')
  return ok(withPersonalProjectIds(await financialStatements.updateSet(userId, parsedParams.data.setId, parsed.data)))
})

export const DELETE = statementsRoute(async ({ userId, params, request }) => {
  const parsed = ParamsSchema.safeParse(params)
  if (!parsed.success) return badRequest('Invalid set ID.')
  const force = new URL(request.url).searchParams.get('force') === 'true'
  return ok(await financialStatements.deleteSet(userId, parsed.data.setId, { force }))
})
