import { ok } from '@/lib/api-response'
import { getStatementPeriodDetail } from '@/lib/tax-close/service'
import { taxCloseRoute } from '../../../_lib'

export const GET = taxCloseRoute(async ({ userId, params }) => {
  return ok(await getStatementPeriodDetail(userId, params.periodId))
})
