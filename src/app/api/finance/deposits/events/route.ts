import { badRequest, ok } from '@/lib/api-response'
import { readJsonBody, taxCloseRoute } from '../../tax-close/_lib'
import { id } from '@/lib/mcp/finance-scope'
import { depositEventInput } from '@/lib/deposits/service'
import { deposits } from '@/lib/deposits/server'

export const POST = taxCloseRoute(async ({ userId, request }) => {
  const input = depositEventInput.safeParse(await readJsonBody(request))
  if (!input.success) return badRequest('Provide a valid deposit event, date and fixed-decimal amount.')
  return ok(await deposits.create(userId, input.data))
}, { attended: true })

export const DELETE = taxCloseRoute(async ({ userId, request }) => {
  const eventId = id.safeParse(new URL(request.url).searchParams.get('eventId'))
  if (!eventId.success) return badRequest('Provide an event ID.')
  return ok(await deposits.remove(userId, eventId.data))
}, { attended: true })
