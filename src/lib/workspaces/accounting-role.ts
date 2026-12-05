export const accountingRoleLabels = {
  STANDARD: 'Standard',
  SHARED_OVERHEAD: 'Shared overhead',
  PERSONAL: 'Personal',
  UNATTRIBUTED: 'Unattributed',
} as const

export type AccountingRole = keyof typeof accountingRoleLabels
type WorkspaceRole = { accountingRole: AccountingRole }

export const scheduleUnitWhere = { type: 'PROPERTY', accountingRole: 'STANDARD' } as const
export const personalWorkspaceWhere = { accountingRole: 'PERSONAL' } as const

export function isScheduleUnit(workspace?: (WorkspaceRole & { type: string }) | null): boolean {
  return workspace?.type === scheduleUnitWhere.type && workspace.accountingRole === scheduleUnitWhere.accountingRole
}

export function isSharedOverhead(workspace?: WorkspaceRole | null): boolean {
  return workspace?.accountingRole === 'SHARED_OVERHEAD'
}

export function isPersonal(workspace?: WorkspaceRole | null): boolean {
  return workspace?.accountingRole === personalWorkspaceWhere.accountingRole
}

export function needsAttribution(workspace?: WorkspaceRole | null): boolean {
  return !workspace || workspace.accountingRole === 'UNATTRIBUTED'
}
