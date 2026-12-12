import { auth } from '@clerk/nextjs/server'
import { notFound, unauthorized, serverError, periodLockResponse } from '@/lib/api-response'
import { checkAttendedRequest, isBrowserSessionRequest } from '@/lib/attended-request'
import { propertyAccountingEnabled } from '@/lib/tax-close/proration-service'
import { FixedAssetServiceError } from '@/lib/fixed-assets/service'
import { MileageServiceError } from '@/lib/mileage/service'

type Handler = (ctx: { userId: string; request: Request; params: Record<string, string> }) => Promise<Response>

/**
 * Shared wrapper for the fixed-assets / mileage routes (R2): Clerk session
 * auth, the `PROPERTY_ACCOUNTING_ENABLED` flag (404 when off, like the
 * statements routes), and service-error → status mapping. Writes to the
 * fixed-asset register are attended (cookie session + same-origin, no
 * bearer token) so promotion/posting/disposal/conversion stay app-only;
 * mileage writes use plain session auth per the SDD route table.
 */
export function propertyAccountingRoute(handler: Handler, options: { attended?: boolean } = {}) {
  return async (request: Request, route?: { params: Promise<Record<string, string>> }) => {
    try {
      if (options.attended && !isBrowserSessionRequest(request)) return unauthorized()
      const { userId, sessionId } = await auth({ acceptsToken: 'session_token' })
      if (!userId || (options.attended && !sessionId)) return unauthorized()
      if (!propertyAccountingEnabled()) return notFound('Record not found.')
      if (options.attended) {
        const refusal = checkAttendedRequest(request, sessionId)
        if (refusal) return refusal
      }
      const params = route ? await route.params : {}

      return await handler({ userId, request, params })
    } catch (error) {
      const locked = periodLockResponse(error)
      if (locked) return locked
      if (error instanceof FixedAssetServiceError || error instanceof MileageServiceError) {
        return Response.json(
          { data: null, error: error.message, ...(error.code ? { meta: { code: error.code } } : {}) },
          { status: error.status },
        )
      }
      console.error('[property-accounting] route failed')
      return serverError()
    }
  }
}

export async function readJsonBody(request: Request): Promise<unknown> {
  return request.json().catch(() => null)
}
