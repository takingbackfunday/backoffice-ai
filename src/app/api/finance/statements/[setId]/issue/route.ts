import { z } from 'zod'
import { badRequest, created } from '@/lib/api-response'
import { financialStatements } from '@/lib/financial-statements/service'
import { readJsonBody, statementsRoute } from '../../_lib'

const ParamsSchema = z.object({ setId: z.string().min(1).max(128) })

const IssueBodySchema = z.strictObject({
  previewHash: z.string().regex(/^[0-9a-f]{64}$/),
  lockThrough: z.literal(true).optional(),
  attestation: z.strictObject({
    name: z.string().trim().min(1).max(200),
    title: z.string().trim().min(1).max(200),
  }),
})

/** Attended: session cookie + same-origin. MCP and bearer tokens are refused. */
export const POST = statementsRoute(async ({ userId, params, request }) => {
  const parsedParams = ParamsSchema.safeParse(params)
  if (!parsedParams.success) return badRequest('Invalid set ID.')
  const parsed = IssueBodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest(parsed.error.issues.map(issue => issue.message).join('; '))
  return created(await financialStatements.issueStatements(
    userId, parsedParams.data.setId, parsed.data.previewHash, parsed.data.attestation,
    ...(parsed.data.lockThrough ? [{ lockThrough: true }] as const : []),
  ))
}, { attended: true })
