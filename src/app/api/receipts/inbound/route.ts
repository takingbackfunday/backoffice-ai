import { authedRoute } from '@/lib/api-handler'
import { notFound, ok } from '@/lib/api-response'
import { inboundReceiptsEnabled } from '@/lib/inbound-receipts/config'
import { listInboundEmails } from '@/lib/inbound-receipts/service'

export const GET = authedRoute({
  handler: async ({ userId }) => {
    if (!inboundReceiptsEnabled()) return notFound('Inbound receipts are disabled')
    const items = await listInboundEmails(userId)
    return ok({ items })
  },
})
