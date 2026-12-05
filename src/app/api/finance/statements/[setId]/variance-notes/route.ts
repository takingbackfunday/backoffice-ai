import { badRequest, ok } from '@/lib/api-response'
import { financialStatements } from '@/lib/financial-statements/service'
import { varianceNotesInput } from '@/lib/financial-statements/variance-notes'
import { readJsonBody, statementsRoute } from '../../_lib'

export const PUT = statementsRoute(async ({ userId, params, request }) => {
  const input = varianceNotesInput.safeParse(await readJsonBody(request))
  if (!input.success) return badRequest('Provide a current version and unique variance notes of up to 500 characters.')
  return ok(await financialStatements.saveVarianceNotes(userId, params.setId, input.data))
}, { attended: true })
