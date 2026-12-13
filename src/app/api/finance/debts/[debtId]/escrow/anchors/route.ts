import { z } from 'zod'
import { escrow } from '@/lib/debts/escrow-server'
import { EscrowServiceError } from '@/lib/debts/escrow-service'
import { debtEscrowRoute, readJsonBody } from '../../../_lib'
import { created, ok } from '@/lib/api-response'

const UpsertEscrowAnchorBodySchema = z.strictObject({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  balanceCents: z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000),
  evidence: z.string().trim().max(500).nullable().optional(),
})

/** List one owned debt's servicer escrow balance anchors (ES-R4, flag-gated, owner-scoped). */
export const GET = debtEscrowRoute(async ({ userId, params }) => {
  return ok({ anchors: await escrow.listEscrowAnchors(userId, params.debtId) })
})

/** Record or correct the servicer-stated escrow balance at a date (attended). */
export const POST = debtEscrowRoute(async ({ userId, request, params }) => {
  const parsed = UpsertEscrowAnchorBodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) {
    throw new EscrowServiceError(`Invalid escrow anchor: ${parsed.error.issues.map(i => i.message).join('; ')}`, 400)
  }
  const anchor = await escrow.upsertEscrowAnchor(userId, params.debtId, parsed.data)
  return created(anchor)
}, { attended: true })
