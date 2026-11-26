import type { McpAuthOptions } from '@clerk/mcp-tools/next'

export const FINANCE_READ = 'finance:read'
export const FINANCE_WRITE = 'finance:write'

export function financeMcpOptions() {
  const value = process.env.MCP_RESOURCE_URL
  if (!value) return null
  const url = new URL(value)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || value !== `${url.origin}/mcp`) {
    throw new Error('MCP_RESOURCE_URL must be the exact HTTPS /mcp URL (HTTP allowed on loopback)')
  }
  return { resourceUrl: value, requiredScopes: [FINANCE_READ], discoverable: false } satisfies McpAuthOptions
}

export function canUseFinance(scopes: readonly string[], write: boolean, role: unknown) {
  return role !== 'tenant' && scopes.includes(FINANCE_READ) && (!write || scopes.includes(FINANCE_WRITE))
}
