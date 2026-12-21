import { z } from 'zod'
import { ESCROW_ENTRY_KINDS } from '@/lib/debts/escrow'
import { escrow } from '@/lib/debts/escrow-server'
import { EscrowServiceError } from '@/lib/debts/escrow-service'
import { debtEscrowRoute, readJsonBody } from '../../_lib'
import { created, ok } from '@/lib/api-response'
import { withProjectAlias, withProjectId } from '@/lib/project-fields'

const CreateEscrowBodySchema = withProjectAlias(z.strictObject({
  workspaceId: z.string().min(1).max(128).nullable().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  kind: z.enum(ESCROW_ENTRY_KINDS),
  amountCents: z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000),
  currency: z.string().trim().min(1).max(3).optional(),
  evidence: z.string().trim().max(500).nullable().optional(),
}))

/** List one owned debt's escrow reserve entries (flag-gated, owner-scoped). */
export const GET = debtEscrowRoute(async ({ userId, params }) => {
  return ok({ entries: (await escrow.listEscrowEntries(userId, { debtId: params.debtId })).map(withProjectId) })
})

/** Record one escrow entry (attended). Split-linked contributions are never created here. */
export const POST = debtEscrowRoute(async ({ userId, request, params }) => {
  const parsed = CreateEscrowBodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) {
    throw new EscrowServiceError(`Invalid escrow entry: ${parsed.error.issues.map(i => i.message).join('; ')}`, 400)
  }
  const createdEntry = await escrow.createEscrowEntry(userId, params.debtId, parsed.data)
  return created(withProjectId(createdEntry))
}, { attended: true })
