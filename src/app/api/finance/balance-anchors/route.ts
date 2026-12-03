import { z } from 'zod'
import { badRequest, created, ok } from '@/lib/api-response'
import { financialStatements } from '@/lib/financial-statements/service'
import { readJsonBody, statementsRoute } from '../statements/_lib'

const id = z.string().min(1).max(128)

const AnchorBodySchema = z.strictObject({
  accountId: id,
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  balanceCents: z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000),
  source: z.enum(['STATEMENT', 'ONLINE_BALANCE', 'OWNER_DECLARED']),
  evidence: z.string().max(500).nullable().optional(),
})

export const GET = statementsRoute(async ({ userId, request }) => {
  const raw = new URL(request.url).searchParams.get('accountIds')
  const accountIds = raw ? raw.split(',').map(value => value.trim()).filter(Boolean) : undefined
  return ok(await financialStatements.listAnchors(userId, accountIds))
})

export const POST = statementsRoute(async ({ userId, request }) => {
  const parsed = AnchorBodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest(parsed.error.issues.map(issue => issue.message).join('; '))
  return created(await financialStatements.createAnchor(userId, parsed.data))
})
