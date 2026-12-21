import { ok } from '@/lib/api-response'
import { allocationBatches } from '@/lib/tax-close/allocation-batch-server'
import { withProjectId } from '@/lib/project-fields'
import { taxCloseRoute, withProjectRows } from '../../../_lib'

export const GET = taxCloseRoute(async ({ userId, params }) => {
  const review = await allocationBatches.review(userId, params.closeId, params.batchId)
  // Additive copies only: `reviewVersion`, source fingerprints and the sealed
  // payload rows keep their stored values; `line` gains `projectId` alongside.
  const response = ok({
    ...review,
    summary: { ...review.summary, groups: withProjectRows(review.summary.groups) },
    rows: review.rows.map(row => ({ ...row, line: row.line ? withProjectId(row.line) : row.line })),
    groups: withProjectRows(review.groups),
  })
  response.headers.set('Cache-Control', 'private, no-store')
  return response
})
