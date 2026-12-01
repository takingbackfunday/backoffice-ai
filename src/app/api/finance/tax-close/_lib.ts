import { auth } from '@clerk/nextjs/server'
import { unauthorized, serverError } from '@/lib/api-response'
import { TaxCloseServiceError } from '@/lib/tax-close/service'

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
      if (options.attended && (request.headers.has('authorization') || !request.headers.has('cookie'))) return unauthorized()
      const { userId, sessionId } = await auth({ acceptsToken: 'session_token' })
      if (!userId || (options.attended && !sessionId)) return unauthorized()
      if (options.attended) {
        const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? (process.env.NODE_ENV === 'development' ? request.url : 'https://backoffice.cv')
        if (request.headers.get('origin') !== new URL(appUrl).origin) {
          return Response.json({ data: null, error: 'Forbidden.' }, { status: 403 })
        }
      }
      const params = route ? await route.params : {}

      return await handler({ userId, request, params })
    } catch (error) {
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
