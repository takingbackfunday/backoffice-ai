import { auth, clerkClient } from '@clerk/nextjs/server'
import { periodLockResponse } from '@/lib/api-response'
import { canUseFinance, FINANCE_READ } from '@/lib/mcp/finance-access'
import { propertyChangeOrigin } from './config'
import { actionBody, intentIdSchema, PropertyChangeError } from './policy'
import { propertyChanges } from './server'

function failure(error: string, status: number) {
  return Response.json({ data: null, error }, { status, headers: { 'Cache-Control': 'no-store' } })
}

export function propertyChangeAction(action: 'apply' | 'discard') {
  return async (request: Request, context: { params: Promise<{ id: string }> }) => {
    if (request.headers.has('authorization') || !request.headers.has('cookie')) return failure('Unauthorized.', 401)

    let userId: string
    try {
      const session = await auth({ acceptsToken: 'session_token' })
      if (!session.userId || !session.sessionId) return failure('Unauthorized.', 401)
      userId = session.userId
    } catch {
      return failure('Sign-in is temporarily unavailable.', 503)
    }

    const origin = propertyChangeOrigin()
    if (!origin) return failure('Record not found.', 404)
    if (request.headers.get('origin') !== origin) return failure('Forbidden.', 403)

    try {
      const user = await (await clerkClient()).users.getUser(userId)
      if (!canUseFinance([FINANCE_READ], false, user.publicMetadata.role)) return failure('Forbidden.', 403)
    } catch {
      return failure('Sign-in is temporarily unavailable.', 503)
    }

    const parsedId = intentIdSchema.safeParse((await context.params).id)
    if (!parsedId.success) return failure('Record not found.', 404)
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return failure('Expected a JSON review version.', 400)
    }
    const body = actionBody.safeParse(await request.json().catch(() => undefined))
    if (!body.success) return failure('Expected a JSON review version.', 400)

    try {
      const data = await propertyChanges.resolveBrowser(userId, parsedId.data, body.data.reviewVersion, action)
      return Response.json({ data, error: null }, { headers: { 'Cache-Control': 'private, no-store' } })
    } catch (error) {
      const locked = periodLockResponse(error)
      if (locked) return locked
      if (error instanceof PropertyChangeError) return failure(error.message, error.status)
      console.error('[property-changes] action failed', action)
      return failure('Backoffice could not complete the operation.', 500)
    }
  }
}
