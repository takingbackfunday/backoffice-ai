import { z } from 'zod/v4'
import { badRequest, ok } from '@/lib/api-response'
import { unmatchMovementMatch } from '@/lib/tax-close/service'
import { readJsonBody, taxCloseRoute } from '../../../_lib'

const BodySchema = z.strictObject({
  expectedUpdatedAt: z.iso.datetime({ precision: 3 }),
})

/** Owner-scoped reverse of one saved movement match in an editable close. */
export const DELETE = taxCloseRoute(async ({ userId, params, request }) => {
  const parsed = BodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest('A current close revision is required.')
  return ok(await unmatchMovementMatch(userId, {
    closeId: params.closeId,
    matchId: params.matchId,
    expectedUpdatedAt: parsed.data.expectedUpdatedAt,
  }))
}, { attended: true })
