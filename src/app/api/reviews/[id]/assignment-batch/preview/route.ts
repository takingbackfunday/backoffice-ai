import { z } from 'zod'
import { authedRoute } from '@/lib/api-handler'
import { ok } from '@/lib/api-response'
import { prisma } from '@/lib/prisma'
import { broadBatchEnabled, reviewPilotEnabled } from '@/lib/domain/review-pilot'
import { AssignmentBatchPreviewBodySchema } from '@/lib/domain/review-schemas'
import { assignmentBatchChoices, previewAssignmentBatch } from '@/lib/domain/broad-batch'
import { reviewAction } from '../../../review-route'

export const POST = reviewAction(AssignmentBatchPreviewBodySchema, previewAssignmentBatch, broadBatchEnabled)

export const GET = authedRoute<{ id: string }>({
  enabled: () => reviewPilotEnabled() && broadBatchEnabled(),
  paramsSchema: z.object({ id: z.string().min(1) }),
  handler: async ({ userId, params }) => ok(await assignmentBatchChoices(prisma, userId, params.id)),
})
