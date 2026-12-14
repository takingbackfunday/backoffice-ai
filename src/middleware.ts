import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server'
import { NextResponse } from 'next/server'
import { resolveIsTenantRole } from '@/lib/role-guard'

// Public pages: no Clerk session required.
const isPublicPage = createRouteMatcher([
  '/sign-in(.*)',
  '/sign-up(.*)',
  '/apply/(.*)',
  '/sign/(.*)',
])

// API paths whose handlers own their auth contract (webhooks, token routes,
// portal session guard, cron secrets, health, uploadthing). Everything else
// under /api/* is an owner API and rejects a tenant session with 403 here;
// unauthenticated requests fall through so the route returns its own JSON 401.
const isAllowedApi = createRouteMatcher([
  '/api/webhooks/(.*)',
  '/api/auth/callback',
  '/api/public/(.*)',
  '/api/health',
  '/api/portal/(.*)',
  '/api/internal/(.*)',
  '/api/rent/generate',
  '/api/uploadthing(.*)',
])

export default clerkMiddleware(async (auth, req) => {
  const path = req.nextUrl.pathname

  if (path === '/api' || path.startsWith('/api/')) {
    if (isAllowedApi(req)) return NextResponse.next()

    const { userId, sessionClaims } = await auth()
    if (userId && await resolveIsTenantRole(userId, sessionClaims)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    // Authenticated owners and unauthenticated callers continue to the route
    // handler; API handlers must return their own JSON 401 when signed out.
    return NextResponse.next()
  }

  const isChangeSetPage = /^\/transactions\/(change-sets|property-changes)\/[^/]+$/.test(path)

  // Pages: enforce at the edge so unauthenticated requests get Clerk's 307
  // to /sign-in instead of a 200 skeleton plus meta-refresh redirect.
  if (!isPublicPage(req)) await auth.protect()

  const { userId, sessionClaims } = await auth()
  const url = req.nextUrl

  // After sign-in/sign-up, route tenants to portal, everyone else to dashboard
  if (userId && (url.pathname === '/sign-in' || url.pathname === '/sign-up')) {
    if (await resolveIsTenantRole(userId, sessionClaims)) {
      return NextResponse.redirect(new URL('/portal', req.url))
    }
    return NextResponse.redirect(new URL('/dashboard', req.url))
  }

  // Prevent tenants from accessing any owner page (everything outside /portal).
  if (userId && await resolveIsTenantRole(userId, sessionClaims) && !isPublicPage(req) && !path.startsWith('/portal')) {
    return NextResponse.redirect(new URL('/portal', req.url))
  }

  if (isChangeSetPage) {
    const response = NextResponse.next()
    response.headers.set('Cache-Control', 'private, no-store')
    return response
  }
})

export const config = {
  // /mcp verifies its own OAuth tokens and must not be redirected to browser sign-in.
  matcher: [
    '/((?!_next|mcp/?$|.*\\..*).*)',
    // Still authenticate malformed ID segments (including a dot) on these routes.
    '/transactions/change-sets/:id',
    '/transactions/property-changes/:id',
    '/api/finance/change-sets/:id/apply',
    '/api/finance/change-sets/:id/discard',
    '/api/finance/property-changes/:id/apply',
    '/api/finance/property-changes/:id/discard',
  ],
}
