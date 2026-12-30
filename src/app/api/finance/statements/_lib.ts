import { auth } from '@clerk/nextjs/server'
import { forbidden, notFound, unauthorized, serverError, periodLockResponse } from '@/lib/api-response'
import { resolveIsTenantRole } from '@/lib/role-guard'
import { financialStatementsEnabled } from '@/lib/financial-statements/config'
import { FinancialStatementsError } from '@/lib/financial-statements/service'
import { checkAttendedRequest, isBrowserSessionRequest } from '@/lib/attended-request'

type Handler = (ctx: { userId: string; request: Request; params: Record<string, string> }) => Promise<Response>

/**
 * Shared wrapper for the app-facing statement routes: Clerk session auth, the
 * feature flag (404 when off), and `FinancialStatementsError` → status
 * mapping. The issue route is attended — session cookie plus same-origin, no
 * bearer token — so MCP or token calls can never issue.
 */
export function statementsRoute(handler: Handler, options: { attended?: boolean } = {}) {
  return async (request: Request, route?: { params: Promise<Record<string, string>> }) => {
    try {
      if (options.attended && !isBrowserSessionRequest(request)) return unauthorized()
      const { userId, sessionId, sessionClaims } = await auth({ acceptsToken: 'session_token' })
      if (!userId || (options.attended && !sessionId)) return unauthorized()
      if (!financialStatementsEnabled(userId)) return notFound('Record not found.')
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
      if (error instanceof FinancialStatementsError) {
        return Response.json(
          { data: null, error: error.message, ...(error.code ? { meta: { code: error.code } } : {}) },
          { status: error.status },
        )
      }
      console.error('[financial-statements] route failed')
      return serverError()
    }
  }
}

export async function readJsonBody(request: Request): Promise<unknown> {
  return request.json().catch(() => null)
}
