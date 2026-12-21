import { ok } from '@/lib/api-response'
import { deleteTaxClose, getCloseStatus } from '@/lib/tax-close/service'
import { withProjectId } from '@/lib/project-fields'
import { taxCloseRoute } from '../_lib'

export const GET = taxCloseRoute(async ({ userId, params }) => {
  return ok(withProjectId(await getCloseStatus(userId, params.closeId)))
})

export const DELETE = taxCloseRoute(async ({ userId, params, request }) => {
  const force = new URL(request.url).searchParams.get('force') === 'true'
  return ok(await deleteTaxClose(userId, params.closeId, { force }))
}, { attended: true })
