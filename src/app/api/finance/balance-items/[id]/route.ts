import { z } from 'zod'
import { badRequest, ok } from '@/lib/api-response'
import { financialStatements } from '@/lib/financial-statements/service'
import { readJsonBody, statementsRoute } from '../../statements/_lib'
import { withProjectAlias, withProjectId } from '@/lib/project-fields'

const ParamsSchema = z.object({ id: z.string().min(1).max(128) })

const PatchBodySchema = withProjectAlias(z.strictObject({
  workspaceId: z.string().min(1).max(128).nullable().optional(),
  kind: z.enum(['FIXED_ASSET_COST', 'IMPROVEMENTS', 'ACCUMULATED_DEPRECIATION', 'OTHER_ASSET', 'OTHER_LIABILITY']).optional(),
  label: z.string().trim().min(1).max(200).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  amountCents: z.number().int().min(0).max(1_000_000_000_000).optional(),
  evidence: z.string().max(500).nullable().optional(),
}))

export const PATCH = statementsRoute(async ({ userId, params, request }) => {
  const parsedParams = ParamsSchema.safeParse(params)
  if (!parsedParams.success) return badRequest('Invalid item ID.')
  const parsed = PatchBodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest(parsed.error.issues.map(issue => issue.message).join('; '))
  return ok(withProjectId(await financialStatements.updateItem(userId, parsedParams.data.id, parsed.data)))
})

export const DELETE = statementsRoute(async ({ userId, params }) => {
  const parsed = ParamsSchema.safeParse(params)
  if (!parsed.success) return badRequest('Invalid item ID.')
  return ok(await financialStatements.deleteItem(userId, parsed.data.id))
})
