import { badRequest, ok } from '@/lib/api-response'
import { prisma } from '@/lib/prisma'
import { changePeriodLock, periodLockSetInput } from '@/lib/period-locks/service'
import { periodLockStatus } from '@/lib/period-locks/status'
import { readJsonBody, taxCloseRoute } from '@/app/api/finance/tax-close/_lib'

export const GET = taxCloseRoute(async ({ userId }) => {
  const response = ok(await periodLockStatus(userId))
  response.headers.set('Cache-Control', 'private, no-store')
  return response
})

export const POST = taxCloseRoute(async ({ userId, request }) => {
  const body = periodLockSetInput.safeParse(await readJsonBody(request))
  if (!body.success) return badRequest('Confirm the current lock, new date and reason.')
  return ok(await prisma.$transaction(tx => changePeriodLock(tx, userId, { ...body.data, source: 'SETTINGS' })))
}, { attended: true })
