import { auth } from '@clerk/nextjs/server'
import { prisma } from '@/lib/prisma'
import { ok, badRequest, unauthorized, forbidden, serverError } from '@/lib/api-response'
import { resolveIsTenantRole } from '@/lib/role-guard'
import { isBusinessType } from '@/lib/business-type'
import { setupBusinessType, BusinessTypeConflictError } from '@/lib/setup/business-type'
import { logger } from '@/lib/log'

export async function POST(request: Request) {
  try {
    const { userId, sessionClaims } = await auth()
    if (!userId) return unauthorized()
    if (await resolveIsTenantRole(userId, sessionClaims)) return forbidden()

    const body = await request.json().catch(() => null)
    const businessType = body?.businessType
    if (!isBusinessType(businessType)) {
      return badRequest('businessType must be "freelance", "property", or "personal"')
    }

    const result = body.upgradeOnly === true
      ? await setupBusinessType(prisma, userId, businessType, true)
      : await setupBusinessType(prisma, userId, businessType)
    return ok({ ...result, overheadProject: result.overheadWorkspace })
  } catch (err) {
    if (err instanceof BusinessTypeConflictError) {
      return Response.json(
        { data: null, error: err.message, meta: { code: err.code, current: err.current } },
        { status: 409 },
      )
    }
    logger.error('setup-business-type', 'POST error', { message: err instanceof Error ? err.message : String(err) })
    return serverError('Failed to save business type')
  }
}
