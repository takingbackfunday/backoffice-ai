import { authedRoute } from '@/lib/api-handler'
import { ok, created } from '@/lib/api-response'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { proactiveMonitorsEnabled } from '@/lib/domain/review-pilot'
import {
  CreateMonitorBodySchema,
  MonitorStatusSchema,
  createMonitor,
  listMonitors,
} from '@/lib/domain/proactive-monitors'

const QuerySchema = z.object({ status: MonitorStatusSchema.optional() })

function serializeMonitor(m: Awaited<ReturnType<typeof listMonitors>>[number]) {
  return {
    ...m,
    snoozedUntil: m.snoozedUntil?.toISOString() ?? null,
    lastEvaluatedAt: m.lastEvaluatedAt?.toISOString() ?? null,
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
    findings: m.findings.map(f => ({ ...f, dismissedAt: f.dismissedAt?.toISOString() ?? null, createdAt: f.createdAt.toISOString() })),
  }
}

export const GET = authedRoute({
  enabled: proactiveMonitorsEnabled,
  handler: async ({ userId, request }) => {
    const status = QuerySchema.parse(Object.fromEntries(new URL(request.url).searchParams)).status
    return ok((await listMonitors(prisma, userId, status)).map(serializeMonitor))
  },
})
export const POST = authedRoute<void, z.infer<typeof CreateMonitorBodySchema>>({
  bodySchema: CreateMonitorBodySchema,
  enabled: proactiveMonitorsEnabled,
  handler: async ({ userId, body }) => {
    const monitor = await createMonitor(prisma, userId, { type: body.type, config: body.config })
    return created({
      ...monitor,
      snoozedUntil: monitor.snoozedUntil?.toISOString() ?? null,
      lastEvaluatedAt: monitor.lastEvaluatedAt?.toISOString() ?? null,
      createdAt: monitor.createdAt.toISOString(),
      updatedAt: monitor.updatedAt.toISOString(),
    })
  },
})
