import { z } from 'zod'
import { badRequest, ok } from '@/lib/api-response'
import { fixedAssets } from '@/lib/fixed-assets/server'
import { DEPRECIATION_CONVENTIONS, DEPRECIATION_METHODS, FIXED_ASSET_CLASSES } from '@/lib/fixed-assets/macrs-tables'
import { propertyAccountingRoute, readJsonBody } from '../../property-accounting/_lib'
import { day } from '../route'
import { withProjectAlias, withProjectId } from '@/lib/project-fields'

const cents = (min = 0) => z.number().int().min(min).max(1_000_000_000_000_000)

const ChangesSchema = withProjectAlias(z.strictObject({
  name: z.string().trim().min(1).max(200).optional(),
  workspaceId: z.string().min(1).max(128).nullable().optional(),
  assetClass: z.enum(FIXED_ASSET_CLASSES).optional(),
  method: z.enum(DEPRECIATION_METHODS).optional(),
  convention: z.enum(DEPRECIATION_CONVENTIONS).optional(),
  recoveryMonths: z.number().int().min(1).max(1200).nullable().optional(),
  currency: z.string().trim().max(3).optional(),
  placedInServiceDate: day.optional(),
  costBasisCents: cents().optional(),
  section179Cents: cents().optional(),
  bonusPct: z.number().int().min(0).max(100).optional(),
  electionSource: z.enum(['FORM_4562', 'PREPARER']).nullable().optional(),
  priorAccumulatedDepreciationCents: cents().optional(),
  priorAsOfDate: day.nullable().optional(),
  evidence: z.string().max(500).nullable().optional(),
  disposedDate: day.nullable().optional(),
  saleProceedsCents: cents().nullable().optional(),
}))

/** One asset with its funding sources and posted depreciation entries. */
export const GET = propertyAccountingRoute(async ({ userId, params }) => {
  const response = ok(withProjectId(await fixedAssets.getFixedAsset(userId, params.id)))
  response.headers.set('Cache-Control', 'private, no-store')
  return response
})

/** Edit config/metadata. Attended; basis/schedule changes refuse once entries exist. */
export const PATCH = propertyAccountingRoute(async ({ userId, request, params }) => {
  const parsed = ChangesSchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest(parsed.error.issues.map(issue => issue.message).join('; '))
  return ok(withProjectId(await fixedAssets.updateFixedAsset(userId, params.id, parsed.data)))
}, { attended: true })

/** Delete an asset (and its entries/sources). Attended. */
export const DELETE = propertyAccountingRoute(async ({ userId, params }) => {
  return ok(await fixedAssets.deleteFixedAsset(userId, params.id))
}, { attended: true })
