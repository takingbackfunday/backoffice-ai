import { badRequest, ok } from '@/lib/api-response'
import { allocationBatches } from '@/lib/tax-close/allocation-batch-server'
import { allocationBatchProposal } from '@/lib/tax-close/allocation-batches'
import { readJsonBody, taxCloseRoute, withProjectRows } from '../../_lib'

export const POST = taxCloseRoute(async ({ userId, params, request }) => {
  const body = await readJsonBody(request)
  if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('Invalid proposal.')
  const input = allocationBatchProposal.safeParse({ ...body, closeId: params.closeId })
  if (!input.success || !input.data.previewVersions) return badRequest('Select 1–200 rows from a current preview.')
  const receipt = await allocationBatches.propose(userId, input.data)
  return ok({ ...receipt, groups: withProjectRows(receipt.groups) })
}, { attended: true })
