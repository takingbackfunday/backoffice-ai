import { z } from 'zod'
import { authedRoute } from '@/lib/api-handler'
import { conflict, notFound, ok } from '@/lib/api-response'
import { requireBankImportSession } from '@/lib/bank-import/authz'
import { BROWSER_LIVE_STATUSES } from '@/lib/bank-import/status'
import { open } from '@/lib/bank-import/secret-box'
import { embeddableLiveViewUrl } from '@/lib/bank-import/live-view-url'
import { bankImportEnabledForUser, withBankImportFlag } from '@/lib/bank-import/flags'

const ParamsSchema = z.object({ id: z.string().min(1) })

const getLiveView = withBankImportFlag(authedRoute<{ id: string }>({
  paramsSchema: ParamsSchema,
  handler: async ({ userId, params }) => {
    if (!bankImportEnabledForUser(userId)) return notFound()
    const session = await requireBankImportSession(userId, params.id)
    if (!BROWSER_LIVE_STATUSES.has(session.status) || !session.liveUrlEnc) return conflict('Live view not available')
    let url: string | null
    try {
      url = embeddableLiveViewUrl(open(session.liveUrlEnc))
    } catch {
      return conflict('Could not open the secure viewer link.', { meta: { code: 'VIEWER_UNREADABLE' } })
    }
    if (!url) return conflict('The browser provider did not supply an embeddable live view.', { meta: { code: 'VIEWER_UNSUPPORTED' } })
    return ok({ url })
  },
}))

export async function GET(...args: Parameters<typeof getLiveView>) {
  const response = await getLiveView(...args)
  response.headers.set('Cache-Control', 'private, no-store')
  return response
}
