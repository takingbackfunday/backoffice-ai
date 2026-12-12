import { ok } from '@/lib/api-response'
import { previewFinalTaxClose } from '@/lib/tax-close/report'
import { taxCloseRoute } from '../../_lib'
import { periodLocksEnabled } from '@/lib/period-locks/guard'

/** Bounded summary: unresolved items capped at 100, count always exact. */
export const GET = taxCloseRoute(async ({ userId, params }) => {
  const { report, finalReview } = await previewFinalTaxClose(userId, params.closeId)
  const enabled = process.env.TAX_CLOSE_FINAL_APPROVAL_ENABLED === '1'
  const response = ok({
    closeId: report.closeId,
    taxYear: report.taxYear,
    workspaceId: report.workspaceId,
    generatedAt: report.generatedAt,
    reconciliation: report.reconciliation,
    bridge: report.bridge,
    propertyTotals: report.propertyTotals,
    sharedOverheadTotals: report.sharedOverheadTotals,
    depositBalances: report.depositBalances,
    nonCashAdjustments: report.nonCashAdjustments,
    taxWarnings: report.taxWarnings,
    periodLockAvailable: periodLocksEnabled(),
    candidateTaxLines: report.candidateTaxLines,
    scheduleE: report.scheduleE,
    prorationSchedule: report.prorationSchedule ?? null,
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
