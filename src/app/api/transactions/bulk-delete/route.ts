import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ok, conflict } from '@/lib/api-response'
import { authedRoute } from '@/lib/api-handler'
import {
  deleteConflictFromError,
  deleteOwnedTransactions,
} from '@/lib/transactions/delete-transactions'

const CascadeConfirmationSchema = z.object({
  splitCount: z.number().int().nonnegative(),
  receiptCount: z.number().int().nonnegative(),
}).strict()

const BulkDeleteSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(200),
  confirmCascade: CascadeConfirmationSchema.optional(),
}).strict()

const BLOCKED_MESSAGE = 'Some transactions cannot be deleted.'
const STALE_MESSAGE = 'The selection changed since confirmation. Review the updated counts and confirm again.'

export const POST = authedRoute<void, z.infer<typeof BulkDeleteSchema>>({
  bodySchema: BulkDeleteSchema,
  handler: async ({ userId, body }) => {
    let result
    try {
      // Bulk deletion always requires an explicit cascade confirmation:
      // a missing confirmCascade is passed as null so the service returns
      // CONFIRMATION_STALE (with fresh counts) instead of cascading splits
      // or unlinking receipts unconsented.
      result = await deleteOwnedTransactions(prisma, userId, body.ids, body.confirmCascade ?? null)
    } catch (error) {
      const mapped = deleteConflictFromError(error, body.ids)
      if (!mapped) throw error
      return conflict(mapped.message, {
        data: { deletedCount: 0, blockers: mapped.blockers },
        meta: { code: mapped.code },
      })
    }

    if (result.ok) {
      return ok({
        deletedCount: result.deletedCount,
        deletedIds: result.deletedIds,
        unlinkedReceiptCount: result.unlinkedReceiptCount,
      })
    }

    // Bulk never returns 404: missing/foreign ids are NOT_FOUND blockers
    // inside this 409 envelope.
    return conflict(result.code === 'CONFIRMATION_STALE' ? STALE_MESSAGE : BLOCKED_MESSAGE, {
      data: {
        deletedCount: 0,
        blockers: result.blockers,
        ...(result.cascadeCounts ? { cascadeCounts: result.cascadeCounts } : {}),
      },
      meta: { code: result.code },
    })
  },
})
