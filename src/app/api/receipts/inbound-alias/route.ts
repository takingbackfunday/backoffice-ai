import { authedRoute } from '@/lib/api-handler'
import { ok } from '@/lib/api-response'
import { inboundReceiptsEnabled } from '@/lib/inbound-receipts/config'
import { getInboundAlias } from '@/lib/inbound-receipts/service'

export const GET = authedRoute({
  handler: async ({ userId }) => {
    if (!inboundReceiptsEnabled()) return ok({ enabled: false, address: null, lastUsedAt: null })
    const alias = await getInboundAlias(userId)
    return ok({ enabled: alias.enabled, address: alias.address, lastUsedAt: alias.lastUsedAt })
  },
})
