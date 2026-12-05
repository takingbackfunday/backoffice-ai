import { badRequest, ok } from '@/lib/api-response'
import { bulkAllocationPreviewInput, previewBulkAllocation } from '@/lib/tax-close/bulk-allocation-preview'
import { WarningScanError } from '@/lib/tax-warnings/service'
import { readJsonBody, taxCloseRoute } from '../../../_lib'

export const GET = taxCloseRoute(async ({ userId, params, request }) => {
  const query = new URL(request.url).searchParams
  const input = bulkAllocationPreviewInput.safeParse({ closeId: params.closeId,
    limit: query.has('limit') ? Number(query.get('limit')) : undefined,
    offset: query.has('offset') ? Number(query.get('offset')) : undefined })
  if (!input.success) return badRequest('Provide a valid close ID and pagination parameters.')
  try {
    const response = ok(await previewBulkAllocation(userId, input.data))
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
  const response = ok(await previewBulkAllocation(userId, input.data))
  response.headers.set('Cache-Control', 'private, no-store')
  return response
}, { attended: true })
