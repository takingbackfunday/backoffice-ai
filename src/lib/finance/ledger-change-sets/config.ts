import { financeMcpResourceUrl } from '@/lib/mcp/finance-access'

export function changeSetOrigin() {
  if (process.env.MCP_FINANCE_CHANGE_SETS_ENABLED !== '1') return null
  try {
    return financeMcpResourceUrl()?.origin ?? null
  } catch {
    return null
  }
}
