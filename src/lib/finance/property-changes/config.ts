import { financeMcpResourceUrl } from '@/lib/mcp/finance-access'

export function propertyChangeEnabled() {
  return process.env.MCP_FINANCE_PROPERTY_CHANGE_ENABLED === '1'
}

export function propertyChangeOrigin() {
  if (!propertyChangeEnabled()) return null
  try {
    return financeMcpResourceUrl()?.origin ?? null
  } catch {
    return null
  }
}
