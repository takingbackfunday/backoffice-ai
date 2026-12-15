import type { BusinessType } from './business-type'
import type { AccountingRole } from './workspaces/accounting-role'

export type AssignmentProject = {
  id: string
  name: string
  type: 'CLIENT' | 'PROPERTY' | 'OTHER'
  accountingRole: AccountingRole
  isActive: boolean
}

export const builtIns = {
  SHARED_OVERHEAD: { name: 'Business overhead', slug: 'business-overhead', detail: 'Shared costs across the business' },
  PERSONAL: { name: 'Personal', slug: 'personal', detail: 'Keep in bank history, exclude from business results' },
} as const
export type BuiltInRole = keyof typeof builtIns

export function isBusiness(bt: BusinessType | null | undefined): bt is 'property' | 'freelance' {
  return bt === 'property' || bt === 'freelance'
}

export function isBuiltIn(role: AccountingRole): role is BuiltInRole {
  return role === 'SHARED_OVERHEAD' || role === 'PERSONAL'
}

// Older accounts can have a Personal or overhead destination with a property
// or client profile. Its role wins; a name or isDefault flag never does.
export function canAssignProject(
  bt: BusinessType | null | undefined,
  project: Pick<AssignmentProject, 'type' | 'accountingRole' | 'isActive'>,
): boolean {
  if (!bt || !project.isActive) return false
  if (isBuiltIn(project.accountingRole)) return isBusiness(bt)
  if (project.accountingRole !== 'STANDARD') return false
  return project.type === (bt === 'property' ? 'PROPERTY' : bt === 'freelance' ? 'CLIENT' : 'OTHER')
}

export function missingBuiltIns(bt: BusinessType | null, projects: readonly AssignmentProject[]) {
  if (!isBusiness(bt)) return []
  return (Object.keys(builtIns) as BuiltInRole[]).filter(role =>
    !projects.some(p => p.isActive && p.accountingRole === role))
}

export function assignableProjectIds(bt: BusinessType | null | undefined, projects: readonly AssignmentProject[]) {
  return new Set(projects.filter(p => p.isActive && canAssignProject(bt, p)).map(p => p.id))
}

export function assignmentName(project: Pick<AssignmentProject, 'name' | 'accountingRole'>) {
  const { name, accountingRole: role } = project
  if (role === 'UNATTRIBUTED') return `${name} · Unassigned`
  if (!isBuiltIn(role) || name.toLowerCase() === builtIns[role].name.toLowerCase()) return name
  return `${name} · ${builtIns[role].name}`
}
