import { escrow } from '@/lib/debts/escrow-server'
import { debtEscrowRoute } from '../../../_lib'
import { ok } from '@/lib/api-response'

/** Delete one manual escrow entry (attended; split-linked entries refuse — change the split instead). */
export const DELETE = debtEscrowRoute(async ({ userId, params }) => {
  return ok(await escrow.deleteEscrowEntry(userId, params.debtId, params.entryId))
}, { attended: true })
