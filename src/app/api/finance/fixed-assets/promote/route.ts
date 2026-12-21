import { z } from 'zod'
import { badRequest, created } from '@/lib/api-response'
import { fixedAssets } from '@/lib/fixed-assets/server'
import { DEPRECIATION_CONVENTIONS, DEPRECIATION_METHODS, FIXED_ASSET_CLASSES } from '@/lib/fixed-assets/macrs-tables'
import { propertyAccountingRoute, readJsonBody } from '../../property-accounting/_lib'
import { day } from '../route'
import { withProjectAlias, withProjectId } from '@/lib/project-fields'

const cents = (min = 0) => z.number().int().min(min).max(1_000_000_000_000_000)

const BodySchema = withProjectAlias(z.strictObject({
  lines: z.array(z.strictObject({
    transactionId: z.string().min(1).max(128),
    splitId: z.string().min(1).max(128).nullable().optional(),
  })).min(1).max(100),
  capitalPurchaseCategoryId: z.string().min(1).max(128),
  asset: withProjectAlias(z.strictObject({
    name: z.string().trim().min(1).max(200),
    assetClass: z.enum(FIXED_ASSET_CLASSES),
    method: z.enum(DEPRECIATION_METHODS).optional(),
    convention: z.enum(DEPRECIATION_CONVENTIONS).optional(),
    recoveryMonths: z.number().int().min(1).max(1200).nullable().optional(),
    currency: z.string().trim().max(3).optional(),
    placedInServiceDate: day.nullable().optional(),
    costBasisCents: cents().optional(),
    section179Cents: cents().optional(),
    bonusPct: z.number().int().min(0).max(100).optional(),
    electionSource: z.enum(['FORM_4562', 'PREPARER']).nullable().optional(),
    workspaceId: z.string().min(1).max(128).nullable().optional(),
    evidence: z.string().max(500).nullable().optional(),
  })),
  expectedSplitRevisions: z.record(z.string(), z.number().int().min(0)).optional(),
}))

/** Promote ledger lines into a new asset (attended reclassification). App-only. */
export const POST = propertyAccountingRoute(async ({ userId, request }) => {
  const parsed = BodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest(parsed.error.issues.map(issue => issue.message).join('; '))
  const result = await fixedAssets.promoteLinesToFixedAsset(userId, parsed.data)
  return created({ ...result, asset: withProjectId(result.asset) })
}, { attended: true })
