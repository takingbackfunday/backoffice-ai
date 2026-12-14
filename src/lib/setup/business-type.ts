import type { PrismaClient } from '@/generated/prisma/client'
import { seedDefaultCategories } from '@/lib/seed-categories'
import { isSerializationConflict } from '@/lib/db-conflicts'
import { isBusinessType, type BusinessType } from '@/lib/business-type'
import { parsePreferences } from '@/types/preferences'

export class BusinessTypeConflictError extends Error {
  readonly status = 409
  readonly code = 'BUSINESS_TYPE_CONFLICT'
  constructor(readonly current: BusinessType) {
    super(`Business type is already set to "${current}" and cannot be changed to a different value.`)
    this.name = 'BusinessTypeConflictError'
  }
}

export interface BusinessTypeSetupResult {
  businessType: BusinessType
  overheadWorkspace: { id: string; name: string; slug: string } | null
  redirectTo: string
  resolvedWithoutSeeding: boolean
}

export function redirectForBusinessType(businessType: BusinessType): string {
  return businessType === 'freelance' ? '/setup/work-profile'
    : businessType === 'property' ? '/portfolio?onboarding=1'
      : '/bank-accounts?onboarding=1'
}

function isUniqueConstraint(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { code?: string }).code === 'P2002'
}

/**
 * Set one typed business type atomically with initial seeding.
 *
 * - Retry of the same choice succeeds without seeding again.
 * - A competing different choice throws BusinessTypeConflictError (409).
 * - Resolving an existing owner (existing categories/projects/accounts) sets
 *   the choice only and never runs destructive category seeding or moves history.
 * - Concurrent setup requests serialize via Serializable transactions.
 */
export async function setupBusinessType(
  db: PrismaClient,
  userId: string,
  requested: BusinessType,
): Promise<BusinessTypeSetupResult> {
  if (!isBusinessType(requested)) {
    throw new Error('Invalid business type')
  }

  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(async (tx) => {
        const pref = await tx.userPreference.findUnique({ where: { userId } })
        if (pref?.businessType) {
          if (pref.businessType !== requested) throw new BusinessTypeConflictError(pref.businessType)
          // Same-choice retry always succeeds without seeding again.
          return {
            businessType: requested,
            overheadWorkspace: null,
            redirectTo: redirectForBusinessType(requested),
            resolvedWithoutSeeding: false,
          }
        }

        const [categoryCount, projectCount, accountCount] = await Promise.all([
          tx.categoryGroup.count({ where: { userId } }),
          tx.workspace.count({ where: { userId } }),
          tx.account.count({ where: { userId } }),
        ])
        const hasExistingHistory = categoryCount > 0 || projectCount > 0 || accountCount > 0

        let overheadWorkspace: BusinessTypeSetupResult['overheadWorkspace'] = null
        if (!hasExistingHistory) {
          await seedDefaultCategories(userId, tx, requested)
          if (requested !== 'personal') {
            const existingDefault = await tx.workspace.findFirst({
              where: { userId, isDefault: true },
              select: { id: true },
            })
            if (!existingDefault) {
              let slug = 'business-overhead'
              let suffix = 1
              while (await tx.workspace.findUnique({ where: { userId_slug: { userId, slug } }, select: { id: true } })) {
                suffix++
                slug = `business-overhead-${suffix}`
              }
              overheadWorkspace = await tx.workspace.create({
                data: {
                  userId,
                  name: 'Business Overhead',
                  slug,
                  type: 'OTHER',
                  description:
                    'General business expenses not tied to a specific client or property — subscriptions, insurance, office costs, etc.',
                  isDefault: true,
                  accountingRole: 'SHARED_OVERHEAD',
                },
                select: { id: true, name: true, slug: true },
              })
            }
          }
        }

        // Retire the legacy JSON copy on resolution without altering other prefs.
        const cleanData = { ...(parsePreferences(pref?.data) as Record<string, unknown>) }
        delete cleanData.businessType
        const nextData = {
          ...cleanData,
          onboardingStep: cleanData.onboardingStep ?? 'accounts',
        }

        if (pref) {
          await tx.userPreference.update({
            where: { userId },
            data: { businessType: requested, data: nextData as never },
          })
        } else {
          await tx.userPreference.create({
            data: { userId, businessType: requested, data: nextData as never },
          })
        }

        return {
          businessType: requested,
          overheadWorkspace,
          redirectTo: redirectForBusinessType(requested),
          resolvedWithoutSeeding: hasExistingHistory,
        }
      }, { isolationLevel: 'Serializable' })
    } catch (err) {
      if (err instanceof BusinessTypeConflictError) throw err
      if (attempt < 2 && (isSerializationConflict(err) || isUniqueConstraint(err))) continue
      if (isSerializationConflict(err)) throw new BusinessTypeConflictError(requested)
      throw err
    }
  }
}
