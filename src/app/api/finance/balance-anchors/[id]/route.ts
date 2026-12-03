import { z } from 'zod'
import { badRequest, ok } from '@/lib/api-response'
import { financialStatements } from '@/lib/financial-statements/service'
import { readJsonBody, statementsRoute } from '../../statements/_lib'

const ParamsSchema = z.object({ id: z.string().min(1).max(128) })

const PatchBodySchema = z.strictObject({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  balanceCents: z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000).optional(),
  source: z.enum(['STATEMENT', 'ONLINE_BALANCE', 'OWNER_DECLARED']).optional(),
  evidence: z.string().max(500).nullable().optional(),
})

export const PATCH = statementsRoute(async ({ userId, params, request }) => {
  const parsedParams = ParamsSchema.safeParse(params)
  if (!parsedParams.success) return badRequest('Invalid anchor ID.')
  const parsed = PatchBodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest(parsed.error.issues.map(issue => issue.message).join('; '))
  return ok(await financialStatements.updateAnchor(userId, parsedParams.data.id, parsed.data))
})

export const DELETE = statementsRoute(async ({ userId, params }) => {
  const parsed = ParamsSchema.safeParse(params)
  if (!parsed.success) return badRequest('Invalid anchor ID.')
  return ok(await financialStatements.deleteAnchor(userId, parsed.data.id))
})
