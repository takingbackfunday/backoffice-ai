import { clerkClient } from '@clerk/nextjs/server'
import { McpAuthError, McpTokenVerificationError, toClerkAuthInfo } from '@clerk/mcp-tools/next'

function clerkUnavailable(status?: number) {
  return new McpAuthError(new McpTokenVerificationError('clerk-unavailable', 'Clerk OAuth verification failed', { status }))
}

export async function verifyFinanceToken(token: string, resource: string, issuer: string) {
  const clerk = await clerkClient()

  if (token.startsWith('oat_') && !token.includes('.')) {
    // Opaque tokens have no locally verifiable claims. Clerk's instance-scoped
    // Backend API authenticates them and checks the exact audience when supplied.
    let verified
    try {
      verified = await clerk.idPOAuthAccessToken.verify(token, { audience: resource })
    } catch (cause) {
      const status = cause && typeof cause === 'object' && 'status' in cause ? cause.status : undefined
      const reason = cause && typeof cause === 'object' && 'reason' in cause ? cause.reason : undefined
      if (status === 400 || status === 404 || reason === 'token-verification-failed') return
      throw clerkUnavailable(typeof status === 'number' ? status : undefined)
    }
    if (verified.expired !== false || verified.revoked !== false || !Array.isArray(verified.aud) || !verified.aud.includes(resource)) return
    if (!verified.subject?.startsWith('user_') || !verified.id || !verified.clientId || !Array.isArray(verified.scopes)) return
    return toClerkAuthInfo({
      isAuthenticated: true, tokenType: 'oauth_token', subject: verified.subject, userId: verified.subject,
      id: verified.id, clientId: verified.clientId, scopes: verified.scopes, getToken: async () => token,
    }, token)
  }

  const parts = token.split('.')
  if (parts.length !== 3) return

  // Use Clerk's OAuth-only verifier for signature, token type, and audience.
  const state = await clerk.authenticateRequest(new Request(resource, {
    headers: { Authorization: `Bearer ${token}` },
  }), { acceptsToken: 'oauth_token', audience: resource })
  if (!state.isAuthenticated) {
    if (state.reason === 'jwk-remote-failed-to-load' || state.message.includes('Error loading Clerk JWKS')) {
      throw clerkUnavailable()
    }
    return
  }
  const auth = state.toAuth()
  if (auth.tokenType !== 'oauth_token' || state.token !== token) return

  // Read claims only from the same token after successful signature verification.
  // The installed Clerk machine-JWT verifier does not enforce a caller-supplied issuer.
  let claims: { iss?: unknown; exp?: unknown } | null
  try {
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  } catch {
    return
  }
  if (claims?.iss !== issuer || typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp <= Date.now() / 1000) return
  return toClerkAuthInfo(auth, token)
}
