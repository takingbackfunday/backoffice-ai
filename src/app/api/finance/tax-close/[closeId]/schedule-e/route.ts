import { ok } from '@/lib/api-response'
import { buildTaxCloseReport } from '@/lib/tax-close/report'
import { taxCloseRoute, withProrationProjectIds, withScheduleEProjectIds } from '../../_lib'

/** Per-property Schedule E workpaper for one owned close (live preview). */
export const GET = taxCloseRoute(async ({ userId, params }) => {
  const report = await buildTaxCloseReport(userId, params.closeId)
  const response = ok({
    closeId: report.closeId,
    taxYear: report.taxYear,
    scheduleE: withScheduleEProjectIds(report.scheduleE),
    ...(report.prorationSchedule ? { prorationSchedule: withProrationProjectIds(report.prorationSchedule) } : {}),
  })
  response.headers.set('Cache-Control', 'private, no-store')
  return response
})
