import { auth } from '@clerk/nextjs/server'
import { notFound, unauthorized, serverError } from '@/lib/api-response'
import { financialStatementsEnabled } from '@/lib/financial-statements/config'
import { FinancialStatementsError } from '@/lib/financial-statements/service'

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
      if (options.attended && (request.headers.has('authorization') || !request.headers.has('cookie'))) return unauthorized()
      const { userId, sessionId } = await auth({ acceptsToken: 'session_token' })
      if (!userId || (options.attended && !sessionId)) return unauthorized()
      if (!financialStatementsEnabled(userId)) return notFound('Record not found.')
      if (options.attended) {
        const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? (process.env.NODE_ENV === 'development' ? request.url : 'https://backoffice.cv')
        if (request.headers.get('origin') !== new URL(appUrl).origin) {
          return Response.json({ data: null, error: 'Forbidden.' }, { status: 403 })
        }
      }
      const params = route ? await route.params : {}

      return await handler({ userId, request, params })
    } catch (error) {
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
