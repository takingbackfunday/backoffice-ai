import { z } from 'zod'
import { badRequest, created, ok } from '@/lib/api-response'
import { financialStatements } from '@/lib/financial-statements/service'
import { readJsonBody, statementsRoute } from '../statements/_lib'
import { withProjectAlias, withProjectId } from '@/lib/project-fields'

const DebtBodySchema = withProjectAlias(z.strictObject({
  creditor: z.string().trim().min(1).max(200),
  kind: z.enum(['MORTGAGE', 'HELOC', 'TERM_LOAN', 'LINE_OF_CREDIT', 'VEHICLE', 'EQUIPMENT', 'OWNER_LOAN', 'OTHER']),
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

export const GET = statementsRoute(async ({ userId }) => ok((await financialStatements.listDebts(userId)).map(withProjectId)))

export const POST = statementsRoute(async ({ userId, request }) => {
  const parsed = DebtBodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest(parsed.error.issues.map(issue => issue.message).join('; '))
  return created(withProjectId(await financialStatements.createDebt(userId, parsed.data)))
})
