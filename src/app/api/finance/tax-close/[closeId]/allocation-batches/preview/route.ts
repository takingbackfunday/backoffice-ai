import { badRequest, ok } from '@/lib/api-response'
import { allocationDisplayLabels } from '@/lib/tax-close/display-labels'
import { bulkAllocationPreviewInput, previewBulkAllocation } from '@/lib/tax-close/bulk-allocation-preview'
import { WarningScanError } from '@/lib/tax-warnings/service'
import { readJsonBody, taxCloseRoute, withProjectRows } from '../../../_lib'

export const GET = taxCloseRoute(async ({ userId, params, request }) => {
  const query = new URL(request.url).searchParams
  const input = bulkAllocationPreviewInput.safeParse({ closeId: params.closeId,
    limit: query.has('limit') ? Number(query.get('limit')) : undefined,
    offset: query.has('offset') ? Number(query.get('offset')) : undefined })
  if (!input.success) return badRequest('Provide a valid close ID and pagination parameters.')
  try {
    const preview = await previewBulkAllocation(userId, input.data)
    const response = ok(await withDisplayLabels(userId, preview))
    response.headers.set('Cache-Control', 'private, no-store')
    return response
  } catch (error) {
    if (error instanceof WarningScanError) return badRequest(error.message)
    throw error
  }
})

// Owner names must not be sent in a URL. This POST is still read-only.
export const POST = taxCloseRoute(async ({ userId, params, request }) => {
  const body = await readJsonBody(request)
  if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('Invalid preview options.')
  const input = bulkAllocationPreviewInput.safeParse({ ...body, closeId: params.closeId })
  if (!input.success) return badRequest('Provide valid project owners and pagination parameters.')
  const preview = await previewBulkAllocation(userId, input.data)
  const response = ok(await withDisplayLabels(userId, preview))
  response.headers.set('Cache-Control', 'private, no-store')
  return response
}, { attended: true })

/**
 * Add owner-facing names for the web preview. The MCP tool output stays ID-only,
 * so this enrichment lives in the route, not in the shared library.
 */
async function withDisplayLabels(userId: string, result: Awaited<ReturnType<typeof previewBulkAllocation>>) {
  const transactionIds = new Set<string>()
  for (const row of result.candidates) transactionIds.add(row.transactionId)
  for (const item of result.exceptions) transactionIds.add(item.transactionId)
  for (const group of result.groups) for (const id of group.exampleIds) transactionIds.add(id)
  const labels = await allocationDisplayLabels(userId, {
    transactionIds: [...transactionIds],
    categoryIds: result.groups.map(group => group.categoryId),
  })
  return { ...result,
    candidates: withProjectRows(result.candidates),
    groups: withProjectRows(result.groups),
    labels: {
      transactions: Object.fromEntries(labels.transaction),
      categories: Object.fromEntries(labels.category),
    } }
}
