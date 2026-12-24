/**
 * Per-call context the MCP registrar (`finance-tools.ts`) hands to every
 * tool handler (SDD: sdd-m4-review-act §1).
 *
 * Identity split: `oauthClientId` (mirrored as `clientId`) is the
 * Clerk-verified OAuth client id from `authInfo.clientId`, usable for
 * binding and authorization checks. `clientName`/`clientVersion` are the
 * self-declared MCP `clientInfo` name/version: display only, never part of
 * any binding, check, or authorization decision.
 */
import { FinanceInputError } from './finance-data'

export type ToolContext = {
  elicit?: (params: {
    mode: 'form'
    message: string
    requestedSchema: Record<string, unknown>
  }) => Promise<{ action: string; content?: Record<string, unknown> }>
  /** Self-declared MCP `clientInfo` name. Display only — never identity. */
  clientName?: string | null
  /** Self-declared MCP `clientInfo` version. Display only — never identity. */
  clientVersion?: string | null
  /**
   * Clerk-verified OAuth client id (`authInfo.clientId`, read only after
   * `isClerkAuthInfo` passes in the registrar), or null when the verified
   * auth info carries no usable client id. Canonical M4 field name.
   */
  oauthClientId?: string | null
  /** The same verified id as `oauthClientId`, under the token claim's name. */
  clientId?: string | null
}

/** SDD error-matrix text for an unverifiable OAuth client (writes nothing). */
export const UNVERIFIED_CLIENT_MESSAGE = 'Could not verify the connecting client. Reconnect and try again.'

/**
 * Extract the verified OAuth client id from Clerk auth info. Callers must
 * only pass auth info that already passed `isClerkAuthInfo` (the registrar
 * does); a hand-built or unverified object must never reach this. Absent,
 * non-string, empty, or blank ids extract as null so M4 handlers can fail
 * closed via `requireVerifiedOAuthClientId`.
 */
export function verifiedOAuthClientId(authInfo: { clientId?: unknown } | null | undefined): string | null {
  const clientId = authInfo?.clientId
  if (typeof clientId !== 'string') return null
  const trimmed = clientId.trim()
  return trimmed ? trimmed : null
}

/**
 * Fail-closed client-id gate for M4 act tools: returns the verified OAuth
 * client id, or throws `FinanceInputError` with the SDD matrix message
 * before any database work. `oauthClientId` is canonical; `clientId` is
 * consulted only when `oauthClientId` is absent (not merely blank).
 */
export function requireVerifiedOAuthClientId(toolContext: Pick<ToolContext, 'oauthClientId' | 'clientId'>): string {
  const candidate = toolContext.oauthClientId ?? toolContext.clientId
  const clientId = typeof candidate === 'string' ? candidate.trim() : ''
  if (!clientId) throw new FinanceInputError(UNVERIFIED_CLIENT_MESSAGE)
  return clientId
}
