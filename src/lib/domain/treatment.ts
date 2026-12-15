import { isBusiness } from '@/lib/assignments'
import type { BusinessType } from '@/lib/business-type'
import type { AccountingRole } from '@/lib/workspaces/accounting-role'

/** Operating measures use the assignment on this line. Never use this
 * predicate to filter bank movement, coverage, reconciliation or exports. */
export function operatingLine(type: BusinessType | null, role?: AccountingRole, statementRole?: string | null, deposit = false) {
  if (deposit || statementRole) return false
  return !isBusiness(type) || role === 'STANDARD' || role === 'SHARED_OVERHEAD'
}

export const measureProject = { select: { accountingRole: true } } as const
export const measureDeposit = { select: { reversedAt: true } } as const
