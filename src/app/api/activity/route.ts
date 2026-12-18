import { authedRoute } from '@/lib/api-handler'
import { ok } from '@/lib/api-response'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { globalIaV2Enabled } from '@/lib/domain/review-pilot'
import { listActivity } from '@/lib/domain/activity'

const QuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(200).optional() })

export const GET = authedRoute({
  enabled: globalIaV2Enabled,
  handler: async ({ userId, request }) => {
    const { limit } = QuerySchema.parse(Object.fromEntries(new URL(request.url).searchParams))
    return ok(await listActivity(prisma, userId, { limit }))
  },
})
