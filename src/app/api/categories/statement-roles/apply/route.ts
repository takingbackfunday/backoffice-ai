import { badRequest, ok } from '@/lib/api-response'
import { readJsonBody, statementsRoute } from '@/app/api/finance/statements/_lib'
import { roleBatchApplyInput } from '@/lib/financial-statements/role-batch'
import { roleBatches } from '@/lib/financial-statements/role-batch-server'

export const POST = statementsRoute(async ({ userId, request }) => {
  const input = roleBatchApplyInput.safeParse(await readJsonBody(request))
  if (!input.success) return badRequest('Provide distinct reviewed categories and their versions.')
  return ok(await roleBatches.apply(userId, input.data))
}, { attended: true })
