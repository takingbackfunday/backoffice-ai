import { auth } from '@clerk/nextjs/server'
import { prisma } from '@/lib/prisma'
import { ok, unauthorized, badRequest, serverError } from '@/lib/api-response'
import { parsePreferences } from '@/types/preferences'
import { logger } from '@/lib/log'

export async function GET() {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    const row = await prisma.userPreference.findUnique({ where: { userId } })
    return ok(parsePreferences(row?.data))
  } catch (err) {
    logger.error('preferences', 'GET error', { message: err instanceof Error ? err.message : String(err) })
    return serverError('Failed to load preferences')
  }
}

export async function POST(request: Request) {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    const patch = await request.json()
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return badRequest('Invalid preferences payload')
    }

    if (patch.aiSettings !== undefined && patch.aiSettings !== null) {
      const ai = patch.aiSettings as Record<string, unknown>
      if (
        typeof ai !== 'object' ||
        Array.isArray(ai) ||
        typeof ai.enabled !== 'boolean' ||
        typeof ai.csvMappingValidation !== 'boolean'
      ) {
        return badRequest('aiSettings must contain boolean enabled and csvMappingValidation')
      }
      patch.aiSettings = {
        enabled: ai.enabled,
        csvMappingValidation: ai.csvMappingValidation,
      }
    }

    // Merge patch into existing preferences (shallow merge of top-level keys)
    const existing = await prisma.userPreference.findUnique({ where: { userId } })
    const current = parsePreferences(existing?.data)
    const merged = { ...current, ...patch }
    // null means "user cleared this field" — remove it entirely so fallbacks work
    for (const k of Object.keys(merged)) {
      if ((merged as Record<string, unknown>)[k] === null) {
        delete (merged as Record<string, unknown>)[k]
      }
    }

    await prisma.userPreference.upsert({
      where: { userId },
      create: { userId, data: merged },
      update: { data: merged },
    })

    return ok(merged)
  } catch (err) {
    logger.error('preferences', 'POST error', { message: err instanceof Error ? err.message : String(err) })
    return serverError('Failed to save preferences')
  }
}
