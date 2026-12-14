import type { PrismaClient } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'

export type BusinessType = 'freelance' | 'property' | 'personal'
export const BUSINESS_TYPES: readonly BusinessType[] = ['freelance', 'property', 'personal'] as const

export function isBusinessType(value: unknown): value is BusinessType {
  return value === 'freelance' || value === 'property' || value === 'personal'
}

export type ProjectType = 'CLIENT' | 'PROPERTY' | 'OTHER'

export const BUSINESS_TYPE_REQUIRED = 'BUSINESS_TYPE_REQUIRED' as const
export const PROJECT_TYPE_NOT_ALLOWED = 'PROJECT_TYPE_NOT_ALLOWED' as const

export class BusinessTypeError extends Error {
  readonly status = 409
  constructor(message: string, readonly code: typeof BUSINESS_TYPE_REQUIRED | typeof PROJECT_TYPE_NOT_ALLOWED = PROJECT_TYPE_NOT_ALLOWED) {
    super(message)
    this.name = 'BusinessTypeError'
  }
}

/** Project creation: Property → PROPERTY, Freelance → CLIENT, Personal → OTHER. */
export function canCreateProjectType(businessType: BusinessType | null | undefined, type: string): boolean {
  if (!businessType) return false
  if (businessType === 'property') return type === 'PROPERTY'
  if (businessType === 'freelance') return type === 'CLIENT'
  if (businessType === 'personal') return type === 'OTHER'
  return false
}

/**
 * Assignments/rules/imports/splits/matching: business users may also use the
 * existing OTHER accounting destinations (e.g. Business Overhead).
 */
export function canAssignWorkspaceType(businessType: BusinessType | null | undefined, workspaceType: string): boolean {
  if (!businessType) return false
  if (businessType === 'personal') return workspaceType === 'OTHER'
  if (businessType === 'property') return workspaceType === 'PROPERTY' || workspaceType === 'OTHER'
  if (businessType === 'freelance') return workspaceType === 'CLIENT' || workspaceType === 'OTHER'
  return false
}

type BusinessTypeDb = Pick<PrismaClient, 'userPreference'>

/** Read the single typed choice from UserPreference.businessType (never legacy JSON). */
export async function getUserBusinessType(userId: string, db: BusinessTypeDb = prisma): Promise<BusinessType | null> {
  const pref = await db.userPreference.findUnique({ where: { userId }, select: { businessType: true } })
  return isBusinessType(pref?.businessType) ? pref!.businessType! : null
}

export async function assertProjectCreationAllowed(userId: string, type: string, db?: BusinessTypeDb): Promise<void> {
  const businessType = await getUserBusinessType(userId, db)
  if (!businessType) {
    throw new BusinessTypeError('Choose how you use Backoffice before creating projects.', BUSINESS_TYPE_REQUIRED)
  }
  if (!canCreateProjectType(businessType, type)) {
    throw new BusinessTypeError(`Your business type (${businessType}) cannot create ${type} projects.`, PROJECT_TYPE_NOT_ALLOWED)
  }
}

export async function assertWorkspaceAssignmentAllowed(userId: string, workspaceType: string, db?: BusinessTypeDb): Promise<void> {
  const businessType = await getUserBusinessType(userId, db)
  if (!businessType) {
    throw new BusinessTypeError('Choose how you use Backoffice before assigning projects.', BUSINESS_TYPE_REQUIRED)
  }
  if (!canAssignWorkspaceType(businessType, workspaceType)) {
    throw new BusinessTypeError(`Your business type (${businessType}) cannot assign ${workspaceType} projects.`, PROJECT_TYPE_NOT_ALLOWED)
  }
}
