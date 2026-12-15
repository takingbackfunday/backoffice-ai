import { z } from 'zod'
import { authedRoute } from '@/lib/api-handler'
import { notFound, ok, conflict } from '@/lib/api-response'
import { prisma } from '@/lib/prisma'
import { getUserBusinessType } from '@/lib/business-type'
import { isBusiness } from '@/lib/assignments'

const bodySchema = z.object({ name: z.string().trim().min(1).max(100), previous: z.string() }).strict()
export const PATCH = authedRoute<{ id: string }, z.infer<typeof bodySchema>>({
  paramsSchema: z.object({ id: z.string().min(1) }), bodySchema,
  handler: async ({ userId, params, body }) => {
    if (!isBusiness(await getUserBusinessType(userId))) return notFound()
    const updated = await prisma.workspace.updateMany({
      where: { id: params.id, userId, isActive: true, accountingRole: { in: ['PERSONAL', 'SHARED_OVERHEAD'] }, name: body.previous },
      data: { name: body.name },
    })
    return updated.count ? ok({ name: body.name }) : conflict('This assignment has changed. Refresh Settings.')
  },
})
