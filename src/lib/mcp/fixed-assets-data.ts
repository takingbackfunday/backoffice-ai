import { z } from 'zod/v4'
import { fixedAssets } from '@/lib/fixed-assets/server'
import { DEPRECIATION_CONVENTIONS, DEPRECIATION_METHODS, FIXED_ASSET_CLASSES } from '@/lib/fixed-assets/macrs-tables'
import { id } from './finance-data'
import { toLegacyProjectFields } from '@/lib/project-fields-v4'

/**
 * Fixed-asset MCP tools (R2). Registered only behind
 * `PROPERTY_ACCOUNTING_ENABLED=1`. Reads and owner-stated onboarding from a
 * prior Form 4562 only — promotion, posting, disposal and legacy conversion
 * stay app-only (attended routes).
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
const cents = (min = 0) => z.number().int().min(min).max(1_000_000_000_000_000)

export const listFixedAssetsSchema = z.strictObject({
  projectId: id.nullable().optional()
    .describe('Property (project) ID. Omit for all assets; pass null for unassigned (portfolio) assets only.'),
  workspaceId: id.nullable().optional()
    .describe('Deprecated alias for projectId.'),
}).transform(toLegacyProjectFields)

export const previewDepreciationScheduleSchema = z.strictObject({
  assetId: id.describe('Fixed asset ID from list_fixed_assets.'),
})

export const createFixedAssetSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  projectId: id.nullable().optional().describe('Property (project) ID, or null/omit for a portfolio asset.'),
  workspaceId: id.nullable().optional().describe('Deprecated alias for projectId.'),
  assetClass: z.enum(FIXED_ASSET_CLASSES),
  method: z.enum(DEPRECIATION_METHODS).optional().describe('Omit for the class default.'),
  convention: z.enum(DEPRECIATION_CONVENTIONS).optional().describe('Omit for the class default.'),
  recoveryMonths: z.number().int().min(1).max(1200).nullable().optional()
    .describe('Required for OTHER when no class default exists; null for LAND.'),
  currency: z.string().trim().max(3).optional(),
  placedInServiceDate: day.describe('YYYY-MM-DD placed-in-service date from the prior Form 4562.'),
  costBasisCents: cents(),
  section179Cents: cents().optional(),
  bonusPct: z.number().int().min(0).max(100).optional(),
  electionSource: z.enum(['FORM_4562', 'PREPARER']).nullable().optional(),
  priorAccumulatedDepreciationCents: cents().optional(),
  priorAsOfDate: day.nullable().optional(),
  evidence: z.string().max(500).nullable().optional()
    .describe('Short non-sensitive evidence note (never account numbers).'),
}).transform(toLegacyProjectFields)

export async function listFixedAssetsTool(userId: string, input: z.output<typeof listFixedAssetsSchema>) {
  return { items: await fixedAssets.listFixedAssets(userId, input.workspaceId), nextPage: null }
}

export async function previewDepreciationScheduleTool(userId: string, input: z.output<typeof previewDepreciationScheduleSchema>) {
  return fixedAssets.previewDepreciationSchedule(userId, input.assetId)
}

export async function createFixedAssetTool(userId: string, input: z.output<typeof createFixedAssetSchema>) {
  // Owner-stated onboarding only: the caller attests these figures came from
  // the owner's prior Form 4562. Promotion/posting/disposal stay app-only.
  return fixedAssets.createFixedAsset(userId, { ...input, provenance: 'OWNER_STATED' })
}
