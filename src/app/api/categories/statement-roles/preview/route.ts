import { badRequest, ok } from '@/lib/api-response'
import { readJsonBody, statementsRoute } from '@/app/api/finance/statements/_lib'
import { roleBatchPreviewInput } from '@/lib/financial-statements/role-batch'
import { roleBatches } from '@/lib/financial-statements/role-batch-server'

export const POST = statementsRoute(async ({ userId, request }) => {
  const input = roleBatchPreviewInput.safeParse(await readJsonBody(request))
  if (!input.success) return badRequest('Provide a valid statement set ID.')
  const response = ok(await roleBatches.preview(userId, input.data))
  response.headers.set('Cache-Control', 'private, no-store')
  return response
})
