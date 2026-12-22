import { z } from 'zod'
import type { PrismaClient } from '@/generated/prisma/client'
import { authedRoute } from '@/lib/api-handler'
import { ok } from '@/lib/api-response'
import { reviewPilotEnabled as enabled } from '@/lib/domain/review-pilot'
import { ReverseReceiptBodySchema, type ReverseInput } from '@/lib/domain/review-schemas'
import { previewCorrection, reverseReviewReceipt } from '@/lib/domain/corrections'
import { prisma } from '@/lib/prisma'

export function reviewAction<B>(bodySchema: z.ZodType<B, z.ZodTypeDef, unknown>,
  action: (db: PrismaClient, userId: string, reviewId: string, input: B) => Promise<unknown>,
  extra?: () => boolean) {
  return authedRoute<{ id: string }, B>({
    enabled: () => enabled() && (!extra || extra()), paramsSchema: z.object({ id: z.string().min(1) }), bodySchema,
    handler: async ({ userId, params, body }) => ok(await action(prisma, userId, params.id, body)),
  })
}

export function correctionRoutes(review: boolean) {
  const options = { enabled: review ? enabled : undefined, paramsSchema: z.object({ receiptId: z.string().min(1) }) }
  return {
    GET: authedRoute<{ receiptId: string }>({ ...options,
      handler: async ({ userId, params }) => ok(await previewCorrection(prisma, userId, params.receiptId, review)),
    }),
    POST: authedRoute<{ receiptId: string }, ReverseInput>({ ...options, bodySchema: ReverseReceiptBodySchema,
      handler: async ({ userId, params, body }) => ok(await reverseReviewReceipt(prisma, userId, params.receiptId, body, review)),
    }),
  }
}
