import { z } from 'zod'
import { badRequest, ok } from '@/lib/api-response'
import { fixedAssets } from '@/lib/fixed-assets/server'
import { propertyAccountingRoute, readJsonBody } from '../../../property-accounting/_lib'
import { day } from '../../route'
import { withProjectId } from '@/lib/project-fields'

const BodySchema = z.strictObject({
  disposedDate: day,
  saleProceedsCents: z.number().int().min(0).max(1_000_000_000_000_000),
  finalDepreciationCents: z.number().int().positive().max(1_000_000_000_000_000).optional(),
})

/** Record a disposal (optional preparer final-year depreciation). Attended, app-only. */
export const POST = propertyAccountingRoute(async ({ userId, request, params }) => {
  const parsed = BodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest(parsed.error.issues.map(issue => issue.message).join('; '))
  const result = await fixedAssets.disposeFixedAsset(userId, params.id, parsed.data)
  return ok({ ...result, asset: withProjectId(result.asset) })
}, { attended: true })
