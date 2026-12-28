import { auth } from '@clerk/nextjs/server'
import { prisma } from '@/lib/prisma'
import { ok, unauthorized, badRequest, serverError } from '@/lib/api-response'
import { parsePreferences } from '@/types/preferences'
import { logger } from '@/lib/log'
import { reviewPilotEnabled, globalIaV2Enabled } from '@/lib/domain/review-pilot'
import { isValidOnboardingGoal } from '@/lib/onboarding/goals'
import { patchUserPreferences } from '@/lib/preferences-store'
import {
  collectTransactionViewScopeIds,
  parseStoredTransactionViews,
  validateTransactionViews,
  MISSING_SCOPE_LABELS,
  type MissingScopeKind,
  type TransactionView,
} from '@/lib/transactions/saved-views'

/**
 * R1b saved views: strictly validate the payload and verify every referenced
 * account/project/category/category-group still belongs to the caller before
 * anything is stored — a view pointing at deleted or foreign scope is
 * rejected (400), never persisted to be silently widened later.
 */
async function validateSavedViewsPatch(userId: string, value: unknown): Promise<string | TransactionView[]> {
  const checked = validateTransactionViews(value)
  if (!checked.ok) return checked.error
  const ids = collectTransactionViewScopeIds(checked.views)
  const owned = async (kind: MissingScopeKind): Promise<boolean> => {
    switch (kind) {
      case 'account':
        return !ids.accountIds.length || (await prisma.account.findMany({ where: { id: { in: ids.accountIds }, userId }, select: { id: true } })).length === ids.accountIds.length
      case 'project':
        return !ids.projectIds.length || (await prisma.project.findMany({ where: { id: { in: ids.projectIds }, userId }, select: { id: true } })).length === ids.projectIds.length
      case 'category':
        return !ids.categoryIds.length || (await prisma.category.findMany({ where: { id: { in: ids.categoryIds }, userId }, select: { id: true } })).length === ids.categoryIds.length
      case 'categoryGroup':
        return !ids.categoryGroupIds.length || (await prisma.categoryGroup.findMany({ where: { id: { in: ids.categoryGroupIds }, userId }, select: { id: true } })).length === ids.categoryGroupIds.length
    }
  }
  for (const kind of ['account', 'project', 'category', 'categoryGroup'] as const) {
    if (!(await owned(kind))) {
      return `A saved view references a missing or unavailable ${MISSING_SCOPE_LABELS[kind]}.`
    }
  }
  return checked.views
}

export async function GET() {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    const row = await prisma.userPreference.findUnique({ where: { userId } })
    const data = parsePreferences(row?.data)
    // Serve businessType from the typed column only (ignore legacy JSON copy).
    delete (data as Record<string, unknown>).businessType
    // Stored saved views are re-validated defensively: malformed entries are
    // dropped from the response, never offered to the client for applying.
    if (data.transactionViews !== undefined) {
      data.transactionViews = parseStoredTransactionViews(data.transactionViews)
    }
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

    // R1b: saved transaction views are stored whole-list in
    // `data.transactionViews`. `null` keeps the generic clear semantics
    // (patchUserPreferences removes the key); anything else must pass strict
    // shape validation (cap 20, preset XOR fixed dates) plus the ownership
    // check for every referenced id, or the write is refused.
    if (patch.transactionViews !== undefined && patch.transactionViews !== null) {
      const checked = await validateSavedViewsPatch(userId, patch.transactionViews)
      if (typeof checked === 'string') return badRequest(checked)
      patch.transactionViews = checked
    }

    const saved = await patchUserPreferences(userId, patch)
    return ok({ ...saved.data, businessType: saved.businessType })
  } catch (err) {
    logger.error('preferences', 'POST error', { message: err instanceof Error ? err.message : String(err) })
    return serverError('Failed to save preferences')
  }
}
