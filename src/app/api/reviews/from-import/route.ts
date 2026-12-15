import { authedRoute } from '@/lib/api-handler'
import { ok } from '@/lib/api-response'
import { prisma } from '@/lib/prisma'
import { reviewPilotEnabled } from '@/lib/domain/review-pilot'
import { StartImportReviewSchema } from '@/lib/domain/review-schemas'
import { reviewImportedRows } from '@/lib/domain/review-service'

export const POST = authedRoute<void, { batchIds: string[] }>({
  enabled: reviewPilotEnabled, bodySchema: StartImportReviewSchema,
  handler: async ({ userId, body }) => ok(await reviewImportedRows(prisma, userId, body.batchIds)),
})
