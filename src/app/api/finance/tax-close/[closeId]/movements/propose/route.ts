import { z } from 'zod'
import { ok, badRequest } from '@/lib/api-response'
import { proposeCloseMovements } from '@/lib/tax-close/service'
import { readJsonBody, taxCloseRoute } from '../../../_lib'

const BodySchema = z.object({
  // Optional; a JSON body is not required to run a proposal.
  windowDays: z.number().int().min(1).max(60).optional(),
}).passthrough()

/** Proposal-only scan — persists nothing. Writing a match is item 3. */
export const POST = taxCloseRoute(async ({ userId, request, params }) => {
  const parsed = BodySchema.safeParse(await readJsonBody(request).then(body => body ?? {}))
  if (!parsed.success) {
    return badRequest(parsed.error.issues.map(i => i.message).join('; '))
  }
  return ok(await proposeCloseMovements(userId, params.closeId, parsed.data.windowDays ?? 5))
})
