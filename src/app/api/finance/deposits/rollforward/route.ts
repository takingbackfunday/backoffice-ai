import { badRequest, ok } from '@/lib/api-response'
import { taxCloseRoute } from '../../tax-close/_lib'
import { depositRollforwardInput } from '@/lib/deposits/service'
import { deposits } from '@/lib/deposits/server'

export const GET = taxCloseRoute(async ({ userId, request }) => {
  const query = new URL(request.url).searchParams
  const input = depositRollforwardInput.safeParse({ leaseId: query.get('leaseId'), year: Number(query.get('year')) })
  if (!input.success) return badRequest('Provide a lease and calendar year.')
  const response = ok(await deposits.rollforward(userId, input.data, true))
  response.headers.set('Cache-Control', 'private, no-store')
  return response
})
