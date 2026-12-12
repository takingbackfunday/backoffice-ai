import { z } from 'zod'
import { badRequest, created } from '@/lib/api-response'
import { fixedAssets } from '@/lib/fixed-assets/server'
import { propertyAccountingRoute, readJsonBody } from '../../../property-accounting/_lib'

const BodySchema = z.strictObject({
  year: z.number().int().min(1900).max(2100),
  basis: z.enum(['RECOMMENDED', 'PREPARER']).optional(),
  annualAmountCents: z.number().int().positive().max(1_000_000_000_000_000).optional(),
})

/** Post one year of depreciation (monthly entries). Attended, app-only. */
export const POST = propertyAccountingRoute(async ({ userId, request, params }) => {
  const parsed = BodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest(parsed.error.issues.map(issue => issue.message).join('; '))
  return created(await fixedAssets.postDepreciation(userId, params.id, parsed.data))
}, { attended: true })
