import { z } from 'zod'
import { ok, badRequest } from '@/lib/api-response'
import { previewAllocation } from '@/lib/tax-close/service'
import { withProjectAlias } from '@/lib/project-fields'
import { readJsonBody, taxCloseRoute, withProjectRows } from '../../../_lib'

// Nested lines dual-accept `projectId`; legacy service target is `workspaceId`.
const treatment = z.enum(['rent_income', 'refundable_deposit', 'expense', 'excluded', 'unresolved'])
const line = withProjectAlias(z.object({
  amountCents: z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000),
  treatment,
  workspaceId: z.string().min(1).nullish(),
  filingOwner: z.string().max(200).nullish(),
  tenantRef: z.string().max(200).nullish(),
  depositRef: z.string().max(200).nullish(),
  evidenceRef: z.string().max(500).nullish(),
}))

const BodySchema = z.object({
  transactionId: z.string().min(1),
  lines: z.array(line).min(1).max(50),
})

export const POST = taxCloseRoute(async ({ userId, request, params }) => {
  const parsed = BodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) {
    return badRequest(parsed.error.issues.map(i => i.message).join('; '))
  }
  const result = await previewAllocation(userId, { ...parsed.data, closeId: params.closeId })
  return ok({
    ...result,
    proposed: { ...result.proposed, propertyTotals: withProjectRows(result.proposed.propertyTotals) },
    delta: { ...result.delta, propertyTotals: withProjectRows(result.delta.propertyTotals) },
  })
})
