import { escrow } from '@/lib/debts/escrow-server'
import { debtEscrowRoute } from '../../../../_lib'
import { ok } from '@/lib/api-response'

/** Delete one servicer escrow balance anchor (attended). */
export const DELETE = debtEscrowRoute(async ({ userId, params }) => {
  return ok(await escrow.deleteEscrowAnchor(userId, params.debtId, params.anchorId))
}, { attended: true })
