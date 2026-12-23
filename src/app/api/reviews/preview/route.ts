import { authedRoute } from '@/lib/api-handler'
import { ok } from '@/lib/api-response'
import { reviewPilotEnabled as enabled } from '@/lib/domain/review-pilot'
import { previewScope } from '@/lib/domain/review-service'
import { prisma } from '@/lib/prisma'

export const GET = authedRoute({ enabled, handler: async ({ userId, request }) => {
  const params = new URL(request.url).searchParams
  return ok(await previewScope(prisma, userId, {
    periodStart: params.get('periodStart') ?? '', periodEnd: params.get('periodEnd') ?? '',
  }))
} })
