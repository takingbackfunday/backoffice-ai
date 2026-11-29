import { ok } from '@/lib/api-response'
import { reconcileStatementPeriod } from '@/lib/tax-close/service'
import { taxCloseRoute } from '../../../../_lib'

export const POST = taxCloseRoute(async ({ userId, params }) => {
  return ok(await reconcileStatementPeriod(userId, params.periodId))
})
