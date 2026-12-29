import { ok } from '@/lib/api-response'
import { listCloseMovementMatches } from '@/lib/tax-close/service'
import { taxCloseRoute } from '../../_lib'

/** Owner-scoped saved movement matches and the revision used by unmatch. */
export const GET = taxCloseRoute(async ({ userId, params }) => {
  const response = ok(await listCloseMovementMatches(userId, params.closeId))
  response.headers.set('Cache-Control', 'private, no-store')
  return response
})
