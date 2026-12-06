import type { McpAuthOptions } from '@clerk/mcp-tools/next'
import { generateProtectedResourceMetadata } from '@clerk/mcp-tools/next'
import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/server'

export const FINANCE_READ = 'finance:read'
export const FINANCE_WRITE = 'finance:write'

export function financeMcpResourceUrl() {
  const value = process.env.MCP_RESOURCE_URL
  if (!value) return null
  const url = new URL(value)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || value !== `${url.origin}/mcp`) {
    throw new Error('MCP_RESOURCE_URL must be the exact HTTPS /mcp URL (HTTP allowed on loopback)')
  }
  return url
}

export function financeMcpConfig() {
  const url = financeMcpResourceUrl()
  if (!url) return null
  const value = url.href
  const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
  if (!publishableKey) throw new Error('MCP requires NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY')
  const metadata = generateProtectedResourceMetadata({ resourceUrl: value, publishableKey, properties: {
    resource_name: 'Backoffice Finance', scopes_supported: [FINANCE_READ, FINANCE_WRITE],
  } })
  const [issuer] = metadata.authorization_servers
  if (url.hostname === 'backoffice.cv' && issuer !== 'https://clerk.backoffice.cv') {
    throw new Error('The production Finance MCP requires the clerk.backoffice.cv Clerk instance')
  }

  return {
    auth: { resourceUrl: value, requiredScopes: [FINANCE_READ], discoverable: false } satisfies McpAuthOptions,
    metadata,
    metadataUrl: getOAuthProtectedResourceMetadataUrl(url),
    issuer,
  }
}

export function canUseFinance(scopes: readonly string[], write: boolean, role: unknown) {
  return role !== 'tenant' && scopes.includes(FINANCE_READ) && (!write || scopes.includes(FINANCE_WRITE))
}

export function mcpDirectApprovalEnabled() {
  return process.env.MCP_DIRECT_APPROVAL_ENABLED === '1'
}
