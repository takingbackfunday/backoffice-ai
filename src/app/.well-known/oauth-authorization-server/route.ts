import { authorizationServerMetadataHandler, metadataCorsHandler, metadataCorsHeaders } from '@clerk/mcp-tools/next'
import { financeMcpConfig } from '@/lib/mcp/finance-access'

export const dynamic = 'force-dynamic'

const relay = authorizationServerMetadataHandler()

export async function GET() {
  const config = financeMcpConfig()
  if (!config) return new Response(null, { status: 404 })
  // The Clerk helper derives the discovery URL from the same publishable key as config.issuer.
  const response = await relay()
  if (!response.ok) return response
  const metadata = await response.clone().json()
  if (metadata?.issuer !== config.issuer) {
    return Response.json({ error: 'invalid_issuer_metadata' }, { status: 502, headers: metadataCorsHeaders })
  }
  return response
}

export const OPTIONS = metadataCorsHandler()
