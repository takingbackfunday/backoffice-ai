import { authedRoute } from '@/lib/api-handler'
import { ok } from '@/lib/api-response'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { proactiveMonitorsEnabled } from '@/lib/domain/review-pilot'
import {
  PatchMonitorBodySchema,
  deleteMonitor,
  dismissFinding,
  getMonitor,
  updateMonitor,
} from '@/lib/domain/proactive-monitors'

const ParamsSchema = z.object({ id: z.string().min(1) })
const FindingPatchSchema = z.object({ findingId: z.string().min(1), dismiss: z.literal(true) }).strict()

function serializeMonitor(m: Awaited<ReturnType<typeof getMonitor>>) {
  return {
    ...m,
    snoozedUntil: m.snoozedUntil?.toISOString() ?? null,
    lastEvaluatedAt: m.lastEvaluatedAt?.toISOString() ?? null,
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
    findings: m.findings.map(f => ({ ...f, dismissedAt: f.dismissedAt?.toISOString() ?? null, createdAt: f.createdAt.toISOString() })),
  }
}

export const GET = authedRoute<{ id: string }>({
  paramsSchema: ParamsSchema,
  enabled: proactiveMonitorsEnabled,
  handler: async ({ userId, params }) => ok(serializeMonitor(await getMonitor(prisma, userId, params.id))),
})

export const PATCH = authedRoute<{ id: string }, z.infer<typeof PatchMonitorBodySchema> | z.infer<typeof FindingPatchSchema>>({
  paramsSchema: ParamsSchema,
  bodySchema: z.union([PatchMonitorBodySchema, FindingPatchSchema]),
  enabled: proactiveMonitorsEnabled,
  handler: async ({ userId, params, body }) => {
    if ('findingId' in body && 'dismiss' in body) {
      const finding = await dismissFinding(prisma, userId, body.findingId, params.id)
      return ok({ id: finding.id, dismissedAt: finding.dismissedAt?.toISOString() ?? null })
    }
    await updateMonitor(prisma, userId, params.id, body as { status?: never; snoozedUntil?: string | null; config?: unknown })
    return ok(serializeMonitor(await getMonitor(prisma, userId, params.id)))
  },
})

export const DELETE = authedRoute<{ id: string }>({
  paramsSchema: ParamsSchema,
  enabled: proactiveMonitorsEnabled,
  handler: async ({ userId, params }) => ok(await deleteMonitor(prisma, userId, params.id)),
})
