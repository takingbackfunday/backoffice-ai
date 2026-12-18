import { auth } from '@clerk/nextjs/server'
import { prisma } from '@/lib/prisma'
import { ok, unauthorized, badRequest, serverError } from '@/lib/api-response'
import { parsePreferences } from '@/types/preferences'
import { logger } from '@/lib/log'
import { reviewPilotEnabled, globalIaV2Enabled } from '@/lib/domain/review-pilot'
import { isValidOnboardingGoal } from '@/lib/onboarding/goals'
import { patchUserPreferences } from '@/lib/preferences-store'

export async function GET() {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    const row = await prisma.userPreference.findUnique({ where: { userId } })
    const data = parsePreferences(row?.data)
    // Serve businessType from the typed column only (ignore legacy JSON copy).
    delete (data as Record<string, unknown>).businessType
    const meta: { reviewEnabled?: true; globalIaV2?: true } = {}
    if (reviewPilotEnabled()) meta.reviewEnabled = true
    if (globalIaV2Enabled()) meta.globalIaV2 = true
    return ok({ ...data, businessType: row?.businessType ?? null }, Object.keys(meta).length ? meta : undefined)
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

    if ('businessType' in patch) {
      return badRequest('businessType can only be set once via /api/setup/business-type')
    }

    // Stage C C6 (HA-C5): goal hint is a known id only. It never changes the
    // saved business type, categories, rules or assignments.
    if (patch.onboardingGoal !== undefined && patch.onboardingGoal !== null
      && !isValidOnboardingGoal(patch.onboardingGoal)) {
      return badRequest('onboardingGoal must be one of: check-rent, follow-up-invoice, understand-spending, prepare-taxes')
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

    const saved = await patchUserPreferences(userId, patch)
    return ok({ ...saved.data, businessType: saved.businessType })
  } catch (err) {
    logger.error('preferences', 'POST error', { message: err instanceof Error ? err.message : String(err) })
    return serverError('Failed to save preferences')
  }
}
