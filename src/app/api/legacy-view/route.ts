import { authedRoute } from '@/lib/api-handler'
import { ok } from '@/lib/api-response'
import { acknowledgeLegacyView, getLegacyView } from '@/lib/domain/legacy-view'
import { prisma } from '@/lib/prisma'

export const GET = authedRoute({ handler: async ({ userId }) => ok(await getLegacyView(prisma, userId)) })

export const POST = authedRoute({ handler: async ({ userId }) => ok(await acknowledgeLegacyView(prisma, userId)) })
