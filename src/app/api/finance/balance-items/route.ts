import { z } from 'zod'
import { badRequest, created, ok } from '@/lib/api-response'
import { financialStatements } from '@/lib/financial-statements/service'
import { readJsonBody, statementsRoute } from '../statements/_lib'
import { withProjectAlias, withProjectId } from '@/lib/project-fields'

const ItemBodySchema = withProjectAlias(z.strictObject({
  workspaceId: z.string().min(1).max(128).nullable().optional(),
  kind: z.enum(['FIXED_ASSET_COST', 'IMPROVEMENTS', 'ACCUMULATED_DEPRECIATION', 'OTHER_ASSET', 'OTHER_LIABILITY']),
  label: z.string().trim().min(1).max(200),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amountCents: z.number().int().min(0).max(1_000_000_000_000),
  evidence: z.string().max(500).nullable().optional(),
}))

export const GET = statementsRoute(async ({ userId }) => ok((await financialStatements.listItems(userId)).map(withProjectId)))

export const POST = statementsRoute(async ({ userId, request }) => {
  const parsed = ItemBodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest(parsed.error.issues.map(issue => issue.message).join('; '))
  return created(withProjectId(await financialStatements.createItem(userId, parsed.data)))
})
