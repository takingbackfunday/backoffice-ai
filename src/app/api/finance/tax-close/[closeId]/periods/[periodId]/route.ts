import { notFound, ok } from '@/lib/api-response'
import { getStatementPeriodDetail } from '@/lib/tax-close/service'
import { taxCloseRoute } from '../../../_lib'

export const GET = taxCloseRoute(async ({ userId, params }) => {
  const detail = await getStatementPeriodDetail(userId, params.periodId)
  // The period must belong to the close named in the URL; a mismatched pair
  // is indistinguishable from a missing/foreign record (never falls back to
  // returning another close's period figures).
  if (detail.closeId !== params.closeId) return notFound('Record not found.')
  return ok(detail)
})
