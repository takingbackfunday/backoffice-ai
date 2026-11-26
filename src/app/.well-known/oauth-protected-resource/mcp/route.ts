import { protectedResourceMetadataHandler } from '@clerk/mcp-tools/next'
import { financeMcpOptions, FINANCE_READ, FINANCE_WRITE } from '@/lib/mcp/finance-access'

export const dynamic = 'force-dynamic'

export function GET(request: Request) {
  const options = financeMcpOptions()
  return options ? protectedResourceMetadataHandler({
    ...options, properties: { resource_name: 'Backoffice Finance', scopes_supported: [FINANCE_READ, FINANCE_WRITE] },
  })(request) : new Response(null, { status: 404 })
}
