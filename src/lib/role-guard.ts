import { clerkClient } from '@clerk/nextjs/server'

/**
 * Single source of truth for tenant-role checks.
 *
 * Tenants may only use `/portal` pages and `/api/portal/*` APIs. Owner routes
 * and all other APIs must reject a tenant session with 403.
 */
export function isTenantRole(sessionClaims: unknown): boolean {
  return (sessionClaims as { metadata?: { role?: string } } | null | undefined)?.metadata?.role === 'tenant'
}

function claimedRole(sessionClaims: unknown): string | undefined {
  const role = (sessionClaims as { metadata?: { role?: unknown } } | null | undefined)?.metadata?.role
  return typeof role === 'string' && role.length > 0 ? role : undefined
}

/**
 * Resolve the tenant role from session claims, falling back to the Clerk
 * Backend API when the session token does not include public metadata
 * (default Clerk session tokens omit `metadata`). Keeps tenant enforcement
 * failing closed across middleware, API wrappers and raw-auth routes.
 */
export async function resolveIsTenantRole(userId: string | null | undefined, sessionClaims: unknown): Promise<boolean> {
  const role = claimedRole(sessionClaims)
  if (role !== undefined) return role === 'tenant'
  if (!userId) return false
  try {
    const clerk = await clerkClient()
    const user = await clerk.users.getUser(userId)
    const metadata = user.publicMetadata as { role?: unknown } | undefined
    return metadata?.role === 'tenant'
  } catch {
    // If Clerk metadata lookup fails, do not widen access; the authenticated
    // user remains subject to the normal owner-scoped lookups. Explicit tenant
    // claims still block above. (Middleware keeps owner access scoped by userId.)
    return false
  }
}
