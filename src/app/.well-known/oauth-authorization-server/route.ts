import { authorizationServerMetadataHandler } from '@clerk/mcp-tools/next'
import { financeMcpOptions } from '@/lib/mcp/finance-access'

export const dynamic = 'force-dynamic'

export function GET() {
  return financeMcpOptions() ? authorizationServerMetadataHandler()() : new Response(null, { status: 404 })
}
