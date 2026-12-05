import { ok } from '@/lib/api-response'
import { allocationBatches } from '@/lib/tax-close/allocation-batch-server'
import { taxCloseRoute } from '../../../_lib'

export const GET = taxCloseRoute(async ({ userId, params }) => {
  const response = ok(await allocationBatches.review(userId, params.closeId, params.batchId))
  response.headers.set('Cache-Control', 'private, no-store')
  return response
})
