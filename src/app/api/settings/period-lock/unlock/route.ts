import { badRequest, ok } from '@/lib/api-response'
import { prisma } from '@/lib/prisma'
import { changePeriodLock, periodUnlockInput } from '@/lib/period-locks/service'
import { readJsonBody, taxCloseRoute } from '@/app/api/finance/tax-close/_lib'

export const POST = taxCloseRoute(async ({ userId, request }) => {
  const body = periodUnlockInput.safeParse(await readJsonBody(request))
  if (!body.success) return badRequest('Confirm the current lock and enter a reason to move it back or clear it.')
  return ok(await prisma.$transaction(tx => changePeriodLock(tx, userId, { ...body.data, source: 'SETTINGS', unlock: true })))
}, { attended: true })
