import type { PrismaClient } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { canAssignProject, type AssignmentProject } from './assignments'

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

export const assignmentSelect = { id: true, name: true, type: true, accountingRole: true, isActive: true } as const

export async function assignmentContext(userId: string) {
  const [businessType, projects] = await Promise.all([
    getUserBusinessType(userId),
    prisma.workspace.findMany({ where: { userId }, select: assignmentSelect, orderBy: { name: 'asc' } }),
  ])
  return { businessType, projects }
}

export function assertAssignmentAllowed(businessType: BusinessType | null, project: AssignmentProject | undefined) {
  if (!businessType) {
    throw new BusinessTypeError('Choose how you use Backoffice before assigning projects.', BUSINESS_TYPE_REQUIRED)
  }
  if (!project || !canAssignProject(businessType, project)) {
    throw new BusinessTypeError('This assignment is unavailable. Choose an active destination for your business type.')
  }
}

export async function assertAssignmentsAllowed(
  userId: string, ids: string[], db: Pick<PrismaClient, 'userPreference' | 'workspace'> = prisma,
) {
  if (!ids.length) return
  const [bt, projects] = await Promise.all([
    getUserBusinessType(userId, db),
    db.workspace.findMany({ where: { userId, id: { in: ids } }, select: assignmentSelect }),
  ])
  const byId = new Map(projects.map(p => [p.id, p]))
  for (const id of ids) assertAssignmentAllowed(bt, byId.get(id))
}
