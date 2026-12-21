import { z } from 'zod'
import { badRequest, created } from '@/lib/api-response'
import { fixedAssets } from '@/lib/fixed-assets/server'
import { FIXED_ASSET_CLASSES } from '@/lib/fixed-assets/macrs-tables'
import { propertyAccountingRoute, readJsonBody } from '../../property-accounting/_lib'
import { day } from '../route'
import { withProjectAlias, withProjectId } from '@/lib/project-fields'

const BodySchema = withProjectAlias(z.strictObject({
  workspaceId: z.string().min(1).max(128).nullable(),
  asOfDate: day,
  landCents: z.number().int().min(0).max(1_000_000_000_000_000),
  buildingAssetClass: z.enum(FIXED_ASSET_CLASSES).optional(),
  accumulatedDepreciationCents: z.number().int().min(0).max(1_000_000_000_000_000).optional(),
  placedInServiceDate: day.nullable().optional(),
  landPlacedInServiceDate: day.nullable().optional(),
  explanation: z.string().max(500).nullable().optional(),
}))

/** One-time conversion of legacy BalanceItems into LAND + building assets. Attended, app-only. */
export const POST = propertyAccountingRoute(async ({ userId, request }) => {
  const parsed = BodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest(parsed.error.issues.map(issue => issue.message).join('; '))
  const result = await fixedAssets.convertLegacyItems(userId, parsed.data)
  return created({ ...withProjectId(result), assets: result.assets.map(row => withProjectId(row)) })
}, { attended: true })
