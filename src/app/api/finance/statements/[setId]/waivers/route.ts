import { z } from 'zod'
import { badRequest, ok } from '@/lib/api-response'
import { financialStatements } from '@/lib/financial-statements/service'
import { readJsonBody, statementsRoute } from '../../_lib'

const ParamsSchema = z.object({ setId: z.string().min(1).max(128) })

const BLOCKER_CODES = [
  'SCOPE_INCOMPLETE', 'MULTI_CURRENCY', 'COVERAGE_GAP', 'ANCHOR_MISSING', 'ANCHOR_CONFLICT',
  'ROLLFORWARD_BREAK', 'UNCLASSIFIED', 'TRANSFER_RESIDUAL', 'FIXED_ASSET_MISSING',
  'DEBT_BALANCE_MISSING', 'EQUITY_DIFFERENCE',
] as const

const WaiversSchema = z.strictObject({
  waivers: z.array(z.strictObject({
    code: z.enum(BLOCKER_CODES),
    subjectKey: z.string().trim().min(1).max(300),
    explanation: z.string().trim().min(1).max(500),
  })).max(500),
})

export const PUT = statementsRoute(async ({ userId, params, request }) => {
  const parsedParams = ParamsSchema.safeParse(params)
  if (!parsedParams.success) return badRequest('Invalid set ID.')
  const parsed = WaiversSchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest(parsed.error.issues.map(issue => issue.message).join('; '))
  const at = new Date().toISOString()
  const set = await financialStatements.setWaivers(userId, parsedParams.data.setId, parsed.data.waivers.map(waiver => ({
    code: waiver.code, subjectKey: waiver.subjectKey, explanation: waiver.explanation, byUserId: userId, at,
  })))
  return ok({ ...set, personalProjectIds: set.personalWorkspaceIds })
})
