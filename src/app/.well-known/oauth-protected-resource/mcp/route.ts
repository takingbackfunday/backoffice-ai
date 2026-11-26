import { metadataCorsHandler, metadataCorsHeaders } from '@clerk/mcp-tools/next'
import { financeMcpConfig } from '@/lib/mcp/finance-access'

export const dynamic = 'force-dynamic'

export function GET(request: Request) {
  const config = financeMcpConfig()
  if (!config || new URL(request.url).pathname !== new URL(config.metadataUrl).pathname) return new Response(null, { status: 404 })
  return Response.json(config.metadata, { headers: metadataCorsHeaders })
}

export const OPTIONS = metadataCorsHandler()
