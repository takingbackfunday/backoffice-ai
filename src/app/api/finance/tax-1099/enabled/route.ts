import { authedRoute } from '@/lib/api-handler'
import { ok } from '@/lib/api-response'
import { tax1099Enabled } from '@/lib/tax-1099/config'

/** Sidebar visibility probe (mirrors `/api/finance/statements/enabled`). */
export const GET = authedRoute({
  handler: async () => ok({ enabled: tax1099Enabled() }),
})
