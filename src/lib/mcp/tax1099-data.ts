/**
 * MCP 1099 tools (SDD §3.13.8, §5) — `preview_1099_readiness` (read),
 * `link_payee_to_vendor` and `update_vendor_tax_profile` (owner-stated
 * writes). Registered only when `TAX_1099_ENABLED=1`, so the catalog is
 * unchanged while the track is dark.
 *
 * The preview returns totals and statuses only: `tinStatus` is
 * PRESENT | MISSING — never TIN digits, addresses, document names or URLs.
 * `update_vendor_tax_profile` has no TIN field by construction; TIN entry
 * stays app-only.
 */
import { z } from 'zod/v4'
import { centsToString } from '@/lib/tax-close/types'
import { TAX_CLASSIFICATION_VALUES } from '@/lib/tax-1099/compute'
import {
  linkPayeeToVendor,
  loadTax1099Report,
  updateVendorTaxProfile,
} from '@/lib/tax-1099/service'
import { id } from './finance-data'

export const preview1099ReadinessSchema = z.strictObject({
  taxYear: z.number().int().min(2000).max(2100),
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
