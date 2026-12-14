/**
 * Single source of truth for tenant-role checks against Clerk session claims.
 *
 * Tenants may only use `/portal` pages and `/api/portal/*` APIs. Owner routes
 * and all other APIs must reject a tenant session with 403.
 */
export function isTenantRole(sessionClaims: unknown): boolean {
  return (sessionClaims as { metadata?: { role?: string } } | null | undefined)?.metadata?.role === 'tenant'
}
