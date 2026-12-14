import { auth } from '@clerk/nextjs/server'
import { unauthorized, forbidden, serverError, periodLockResponse } from '@/lib/api-response'
import { resolveIsTenantRole } from '@/lib/role-guard'
import { TaxCloseServiceError } from '@/lib/tax-close/service'
import { checkAttendedRequest, isBrowserSessionRequest } from '@/lib/attended-request'

type Handler = (ctx: { userId: string; request: Request; params: Record<string, string> }) => Promise<Response>

/**
 * Shared wrapper for the app-facing tax-close routes: Clerk session auth plus
 * `TaxCloseServiceError` → status mapping. The API contract mirrors the MCP
 * tools, but a 409 stale-revision conflict stays a 409 (never folded into a
 * generic 500) so the UI can offer a refresh.
 */
export function taxCloseRoute(handler: Handler, options: { attended?: boolean } = {}) {
  return async (request: Request, route?: { params: Promise<Record<string, string>> }) => {
    try {
      if (options.attended && !isBrowserSessionRequest(request)) return unauthorized()
      const { userId, sessionId, sessionClaims } = await auth({ acceptsToken: 'session_token' })
      if (!userId) return unauthorized()
      if (await resolveIsTenantRole(userId, sessionClaims)) return forbidden()
      if (options.attended) {
        const refusal = checkAttendedRequest(request, sessionId)
        if (refusal) return refusal
      }
      const params = route ? await route.params : {}

      return await handler({ userId, request, params })
    } catch (error) {
      const locked = periodLockResponse(error)
      if (locked) return locked
      if (error instanceof TaxCloseServiceError) {
        return Response.json(
          { data: null, error: error.message, ...(error.code ? { meta: { code: error.code } } : {}) },
          { status: error.status },
        )
      }
      console.error('[tax-close] route failed')
      return serverError()
    }
  }
}

export async function readJsonBody(request: Request): Promise<unknown> {
  return request.json().catch(() => null)
}
