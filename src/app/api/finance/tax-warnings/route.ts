import { authedRoute } from '@/lib/api-handler'
import { badRequest, notFound, ok } from '@/lib/api-response'
import { taxWarningsInput } from '@/lib/tax-warnings/contracts'
import { listTaxWarnings, WarningScanError } from '@/lib/tax-warnings/service'
import { closeVelocityEnabled } from '@/lib/workspaces/close-velocity-config'

export const GET = authedRoute({ handler: async ({ userId, request }) => {
  if (!closeVelocityEnabled()) return notFound()
  const params = new URL(request.url).searchParams
  const parsed = taxWarningsInput.safeParse({ year: Number(params.get('year')),
    limit: params.has('limit') ? Number(params.get('limit')) : undefined,
    offset: params.has('offset') ? Number(params.get('offset')) : undefined,
    grouped: params.has('grouped') ? params.get('grouped') === 'true' : undefined,
    code: params.get('code') ?? undefined })
  if (!parsed.success) return badRequest('Provide a valid calendar year, limit and offset.')
  try {
    const response = ok(await listTaxWarnings(userId, parsed.data))
    response.headers.set('Cache-Control', 'private, no-store')
    return response
  } catch (error) {
    if (error instanceof WarningScanError) return badRequest(error.message)
    throw error
  }
} })
