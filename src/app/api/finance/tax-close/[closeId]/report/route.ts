import { ok } from '@/lib/api-response'
import { buildTaxCloseReport } from '@/lib/tax-close/report'
import { taxCloseRoute } from '../../_lib'

/** Bounded summary: unresolved items capped at 100, count always exact. */
export const GET = taxCloseRoute(async ({ userId, params }) => {
  const report = await buildTaxCloseReport(userId, params.closeId)
  return ok({
    closeId: report.closeId,
    taxYear: report.taxYear,
    workspaceId: report.workspaceId,
    generatedAt: report.generatedAt,
    reconciliation: report.reconciliation,
    bridge: report.bridge,
    propertyTotals: report.propertyTotals,
    depositBalances: report.depositBalances,
    candidateTaxLines: report.candidateTaxLines,
    unresolvedItems: report.unresolvedItems.slice(0, 100),
    unresolvedCount: report.unresolvedItems.length,
    allocationVersions: report.allocationVersions,
  })
})
