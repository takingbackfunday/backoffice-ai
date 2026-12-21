import { z } from 'zod'
import { badRequest, created, ok } from '@/lib/api-response'
import { fixedAssets } from '@/lib/fixed-assets/server'
import { DEPRECIATION_CONVENTIONS, DEPRECIATION_METHODS, FIXED_ASSET_CLASSES } from '@/lib/fixed-assets/macrs-tables'
import { propertyAccountingRoute, readJsonBody } from '../property-accounting/_lib'
import { projectFilter, withProjectAlias, withProjectId } from '@/lib/project-fields'

export const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
const optionalDay = day.nullable().optional()
const cents = (min = 0) => z.number().int().min(min).max(1_000_000_000_000_000)

export const FixedAssetBodySchema = withProjectAlias(z.strictObject({
  name: z.string().trim().min(1).max(200),
  workspaceId: z.string().min(1).max(128).nullable().optional(),
  assetClass: z.enum(FIXED_ASSET_CLASSES),
  method: z.enum(DEPRECIATION_METHODS).optional(),
  convention: z.enum(DEPRECIATION_CONVENTIONS).optional(),
  recoveryMonths: z.number().int().min(1).max(1200).nullable().optional(),
  currency: z.string().trim().max(3).optional(),
  placedInServiceDate: day,
  costBasisCents: cents(),
  section179Cents: cents().optional(),
  bonusPct: z.number().int().min(0).max(100).optional(),
  electionSource: z.enum(['FORM_4562', 'PREPARER']).nullable().optional(),
  priorAccumulatedDepreciationCents: cents().optional(),
  priorAsOfDate: optionalDay,
  evidence: z.string().max(500).nullable().optional(),
  provenance: z.enum(['APP', 'OWNER_STATED']).optional(),
}))

/** Fixed-asset register list (optionally one workspace). Read-only. */
export const GET = propertyAccountingRoute(async ({ userId, request }) => {
  const filter = projectFilter(new URL(request.url).searchParams)
  if (!filter.ok) return badRequest(filter.error)
  const assets = await fixedAssets.listFixedAssets(userId, filter.projectId ?? undefined)
  const response = ok(assets.map(row => withProjectId(row)))
  response.headers.set('Cache-Control', 'private, no-store')
  return response
})

/** Create a register asset. Attended (app-only write). */
export const POST = propertyAccountingRoute(async ({ userId, request }) => {
  const parsed = FixedAssetBodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest(parsed.error.issues.map(issue => issue.message).join('; '))
  return created(withProjectId(await fixedAssets.createFixedAsset(userId, parsed.data)))
}, { attended: true })
