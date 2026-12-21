import { badRequest, notFound, ok } from '@/lib/api-response'
import { allocationBatches } from '@/lib/tax-close/allocation-batch-server'
import { allocationBatchAction, allocationBatchResolution } from '@/lib/tax-close/allocation-batches'
import { readJsonBody, taxCloseRoute, withProjectRows } from '../../../../_lib'

export const POST = taxCloseRoute(async ({ userId, params, request }) => {
  const action = allocationBatchAction.safeParse(params.action)
  if (!action.success) return notFound()
  const input = allocationBatchResolution.safeParse(await readJsonBody(request))
  if (!input.success) return badRequest('A valid review version is required.')
  const receipt = await allocationBatches.resolve(userId, params.closeId, params.batchId, input.data.reviewVersion, action.data)
  return ok({ ...receipt, groups: withProjectRows(receipt.groups) })
}, { attended: true })
