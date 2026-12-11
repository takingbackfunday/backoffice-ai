/**
 * MCP 1099 tools (SDD §3.13.8, §5) — `preview_1099_readiness`,
 * `list_vendors` and `get_vendor` (reads), `link_payee_to_vendor`,
 * `update_vendor_tax_profile` and `create_vendor` (owner-stated writes). Registered only when
 * `TAX_1099_ENABLED=1`, so the catalog is unchanged while the track is dark.
 *
 * The preview and vendor reads return totals, statuses and TIN presence
 * only: `tinStatus` is PRESENT | MISSING — never TIN digits, document
 * names or URLs. `list_vendors` also omits mailing addresses; `get_vendor`
 * mirrors the `update_vendor_tax_profile` response. `update_vendor_tax_profile`
 * has no TIN field by construction; TIN entry stays app-only.
 */
import { z } from 'zod/v4'
import { centsToString } from '@/lib/tax-close/types'
import { TAX_CLASSIFICATION_VALUES } from '@/lib/tax-1099/compute'
import {
  createVendorTaxProfile,
  getVendorTaxProfile,
  linkPayeeToVendor,
  listVendorTaxProfiles,
  loadTax1099Report,
  updateVendorTaxProfile,
  VendorTaxProfileError,
} from '@/lib/tax-1099/service'

export { VendorTaxProfileError }
import { id, paged, pagination } from './finance-data'

export const preview1099ReadinessSchema = z.strictObject({
  taxYear: z.number().int().min(2000).max(2100),
})

export const listVendorsSchema = z.strictObject(pagination)

export const getVendorSchema = z.strictObject({
  vendorId: id,
})

export const linkPayeeToVendorSchema = z.strictObject({
  payeeId: id,
  vendorId: id.nullable().describe('Owned vendor to link the payee to; null unlinks.'),
})

export const updateVendorTaxProfileSchema = z.strictObject({
  vendorId: id,
  taxClassification: z.enum(TAX_CLASSIFICATION_VALUES).optional(),
  isAttorney: z.boolean().optional(),
  is1099Trackable: z.boolean().optional(),
  mailingAddress: z.string().max(500).nullable().optional(),
})

// No taxId/taxIdCipher field by construction: strictObject rejects TIN input.
export const createVendorSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  taxClassification: z.enum(TAX_CLASSIFICATION_VALUES).default('UNKNOWN'),
  isAttorney: z.boolean().default(false),
  is1099Trackable: z.boolean().default(true),
  mailingAddress: z.string().trim().max(500).nullable().optional(),
  specialty: z.string().trim().max(200).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  linkPayeeId: id.optional().describe('Optional owned payee to link atomically to the new vendor.'),
  allowDuplicateName: z.boolean().default(false),
})

export async function preview1099ReadinessTool(
  userId: string,
  input: z.output<typeof preview1099ReadinessSchema>,
) {
  const { report, scopeSource, accountIds } = await loadTax1099Report(userId, input.taxYear)
  return {
    taxYear: report.taxYear,
    threshold: centsToString(report.thresholdCents),
    disclaimer: report.disclaimer,
    scopeSource,
    accountCount: accountIds.length,
    rows: report.rows.map((row) => ({
      key: row.key,
      vendorId: row.vendorId,
      payeeId: row.payeeId,
      label: row.label,
      status: row.status,
      total: centsToString(row.totalCents),
      excludedNetwork: centsToString(row.excludedNetworkCents),
      tinStatus: row.tinStatus,
      candidateLines: row.candidateLineCount,
      excludedLines: row.excludedNetworkLineCount,
    })),
    totals: {
      candidate: centsToString(report.totals.candidateCents),
      excludedNetwork: centsToString(report.totals.excludedNetworkCents),
      atOrAboveThreshold: centsToString(report.totals.atOrAboveThresholdCents),
      ready: centsToString(report.totals.readyCents),
    },
  }
}

export async function listVendorsTool(
  userId: string,
  input: z.output<typeof listVendorsSchema>,
) {
  return paged(input, window => listVendorTaxProfiles(userId, window))
}

export async function getVendorTool(
  userId: string,
  input: z.output<typeof getVendorSchema>,
) {
  return getVendorTaxProfile(userId, input.vendorId)
}

export async function linkPayeeToVendorTool(
  userId: string,
  input: z.output<typeof linkPayeeToVendorSchema>,
) {
  return linkPayeeToVendor(userId, input.payeeId, input.vendorId)
}

export async function updateVendorTaxProfileTool(
  userId: string,
  input: z.output<typeof updateVendorTaxProfileSchema>,
) {
  const { vendorId, ...fields } = input
  return updateVendorTaxProfile(userId, vendorId, fields)
}

export async function createVendorTool(
  userId: string,
  input: z.output<typeof createVendorSchema>,
) {
  return createVendorTaxProfile(userId, input)
}
