import { ok } from '@/lib/api-response'
import { listCloseTransactions } from '@/lib/tax-close/service'
import { taxCloseRoute, withProjectRows } from '../../_lib'

export const GET = taxCloseRoute(async ({ userId, params }) => {
  const page = await listCloseTransactions(userId, params.closeId, { limit: 500 })
  return ok(page.items.map(item => ({
    ...item,
    splits: withProjectRows(item.splits),
    allocation: item.allocation
      ? { ...item.allocation, lines: withProjectRows(item.allocation.lines) }
      : item.allocation,
  })))
})
