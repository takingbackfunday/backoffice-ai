import { z } from 'zod'
import { badRequest, created, ok } from '@/lib/api-response'
import { financialStatements } from '@/lib/financial-statements/service'
import { readJsonBody, statementsRoute } from './_lib'
import { withPersonalProjectIds, withProjectAlias } from '@/lib/project-fields'

export const SetBodySchema = withProjectAlias(z.strictObject({
  entityName: z.string().trim().min(1).max(200),
  basis: z.enum(['CASH']).optional(),
  fiscalYear: z.number().int().min(2000).max(2100),
  asOfDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  accountIds: z.array(z.string().min(1).max(128)).min(1).max(200),
  personalWorkspaceIds: z.array(z.string().min(1).max(128)).max(200).optional(),
  comparatives: z.array(z.enum(['PRIOR_YTD', 'PRIOR_FY'])).max(2).optional(),
  includeDepreciation: z.boolean().optional(),
}))

export const GET = statementsRoute(async ({ userId }) => ok((await financialStatements.listSets(userId)).map(withPersonalProjectIds)))

export const POST = statementsRoute(async ({ userId, request }) => {
  const parsed = SetBodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest(parsed.error.issues.map(issue => issue.message).join('; '))
  return created(withPersonalProjectIds(await financialStatements.createSet(userId, parsed.data)))
})
