import { z } from 'zod'
import { badRequest, ok } from '@/lib/api-response'
import { financialStatements } from '@/lib/financial-statements/service'
import { readJsonBody, statementsRoute } from '../../statements/_lib'
import { withProjectAlias, withProjectId } from '@/lib/project-fields'

const ParamsSchema = z.object({ debtId: z.string().min(1).max(128) })

const PatchBodySchema = withProjectAlias(z.strictObject({
  creditor: z.string().trim().min(1).max(200).optional(),
  kind: z.enum(['MORTGAGE', 'HELOC', 'TERM_LOAN', 'LINE_OF_CREDIT', 'VEHICLE', 'EQUIPMENT', 'OWNER_LOAN', 'OTHER']).optional(),
  workspaceId: z.string().min(1).max(128).nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  originalAmountCents: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
  originationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  interestRatePct: z.number().min(0).max(100).nullable().optional(),
  monthlyPaymentCents: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
  maturityDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  collateral: z.string().trim().max(200).nullable().optional(),
  status: z.enum(['CURRENT', 'PAST_DUE', 'PAID_OFF']).optional(),
  toBeRefinanced: z.boolean().optional(),
}))

export const PATCH = statementsRoute(async ({ userId, params, request }) => {
  const parsedParams = ParamsSchema.safeParse(params)
  if (!parsedParams.success) return badRequest('Invalid debt ID.')
  const parsed = PatchBodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest(parsed.error.issues.map(issue => issue.message).join('; '))
  return ok(withProjectId(await financialStatements.updateDebt(userId, parsedParams.data.debtId, parsed.data)))
})

export const DELETE = statementsRoute(async ({ userId, params }) => {
  const parsed = ParamsSchema.safeParse(params)
  if (!parsed.success) return badRequest('Invalid debt ID.')
  return ok(await financialStatements.deleteDebt(userId, parsed.data.debtId))
})
