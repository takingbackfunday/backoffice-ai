import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server'
import { NextResponse } from 'next/server'

const isPublicRoute = createRouteMatcher([
  '/sign-in(.*)',
  '/sign-up(.*)',
  '/api/webhooks/(.*)',
  '/api/auth/callback',
  '/apply/(.*)',
  '/sign/(.*)',
  '/api/public/(.*)',
  '/api/health',
])

export default clerkMiddleware(async (auth, req) => {
  const path = req.nextUrl.pathname
  // API routes perform their own auth and return JSON 401s: authedRoute /
  // taxCloseRoute session checks, change-set actions, cron secrets
  // (/api/internal/*, /api/rent/generate), webhooks, public tokens, and
  // uploadthing. Let them through untouched so Clerk's page redirect/404
  // never replaces the JSON contract.
  if (path === '/api' || path.startsWith('/api/')) return NextResponse.next()
  if (/^\/transactions\/(change-sets|property-changes)\/[^/]+$/.test(path)) {
    await auth.protect()
    const response = NextResponse.next()
    response.headers.set('Cache-Control', 'private, no-store')
    return response
  }
  // Pages: enforce at the edge so unauthenticated requests get Clerk's 307
  // to /sign-in instead of a 200 skeleton plus meta-refresh redirect.
  if (!isPublicRoute(req)) await auth.protect()

  const { userId, sessionClaims } = await auth()
  const url = req.nextUrl

  // After sign-in/sign-up, route tenants to portal, everyone else to dashboard
  if (userId && (url.pathname === '/sign-in' || url.pathname === '/sign-up')) {
    const role = (sessionClaims?.metadata as Record<string, string> | undefined)?.role
    if (role === 'tenant') {
      return NextResponse.redirect(new URL('/portal', req.url))
    }
    return NextResponse.redirect(new URL('/dashboard', req.url))
  }

  // Prevent tenants from accessing owner routes
  if (userId && url.pathname.startsWith('/dashboard')) {
    const role = (sessionClaims?.metadata as Record<string, string> | undefined)?.role
    if (role === 'tenant') {
      return NextResponse.redirect(new URL('/portal', req.url))
    }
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
