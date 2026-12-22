import { ok } from '@/lib/api-response'
import { previewFinalTaxClose } from '@/lib/tax-close/report'
import { taxCloseRoute, withProjectRows, withProrationProjectIds, withScheduleEProjectIds } from '../../_lib'
import { withProjectId } from '@/lib/project-fields'
import { periodLocksEnabled } from '@/lib/period-locks/guard'

/** Bounded summary: unresolved items capped at 100, count always exact. */
export const GET = taxCloseRoute(async ({ userId, params }) => {
  const { report, finalReview } = await previewFinalTaxClose(userId, params.closeId)
  const enabled = process.env.TAX_CLOSE_FINAL_APPROVAL_ENABLED === '1'
  const response = ok({
    closeId: report.closeId,
    taxYear: report.taxYear,
    workspaceId: report.workspaceId,
    projectId: report.workspaceId,
    generatedAt: report.generatedAt,
    reconciliation: withProjectId(report.reconciliation),
    bridge: report.bridge,
    propertyTotals: withProjectRows(report.propertyTotals),
    sharedOverheadTotals: withProjectRows(report.sharedOverheadTotals),
    depositBalances: report.depositBalances,
    nonCashAdjustments: withProjectRows(report.nonCashAdjustments),
    taxWarnings: report.taxWarnings,
    periodLockAvailable: periodLocksEnabled(),
    candidateTaxLines: report.candidateTaxLines,
    scheduleE: withScheduleEProjectIds(report.scheduleE),
    prorationSchedule: withProrationProjectIds(report.prorationSchedule) ?? null,
    unresolvedItems: report.unresolvedItems.slice(0, 100),
    unresolvedCount: report.unresolvedItems.length,
    allocationVersions: report.allocationVersions,
    finalReview: {
      ...finalReview,
      blockers: enabled ? finalReview.blockers : ['Final approval is not enabled for this deployment.', ...finalReview.blockers],
      previewHash: enabled ? finalReview.previewHash : null,
    },
  })
  response.headers.set('Cache-Control', 'private, no-store')
  return response
})
