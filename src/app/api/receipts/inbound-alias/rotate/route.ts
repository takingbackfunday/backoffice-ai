import { authedRoute } from '@/lib/api-handler'
import { notFound, ok } from '@/lib/api-response'
import { inboundReceiptsEnabled } from '@/lib/inbound-receipts/config'
import { rotateInboundAlias } from '@/lib/inbound-receipts/service'

/** Attended rotation: the previous token stays valid for 14 days (SDD §3.12). */
export const POST = authedRoute({
  handler: async ({ userId }) => {
    if (!inboundReceiptsEnabled()) return notFound('Inbound receipts are disabled')
    const alias = await rotateInboundAlias(userId)
    return ok({ enabled: alias.enabled, address: alias.address, lastUsedAt: alias.lastUsedAt })
  },
})
