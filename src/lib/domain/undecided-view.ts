import type { Prisma } from '@/generated/prisma/client'
import { isBusiness } from '@/lib/assignments'
import { isBusinessType } from '@/lib/business-type'
import { loadRows } from './records'
import { summarize } from './currency-summary'
import type { Tx } from './scope'

/** D: display-only Undecided overview for any business owner with business
 * rows that have no destination (Unassigned or legacy Unattributed). Never use
 * these totals in operating measures, exports, matching, P&L or tax math. */
export interface UndecidedBusinessView {
  truncated: boolean
  totals: ReturnType<typeof summarize>
}

const undecidedWhere = (userId: string): Prisma.TransactionWhereInput => ({
  account: { userId },
  OR: [
    { splits: { none: {} }, OR: [
      { workspaceId: null },
      { workspace: { is: { accountingRole: 'UNATTRIBUTED' } } },
    ] },
    { splits: { some: { OR: [
      { workspaceId: null },
      { workspace: { is: { accountingRole: 'UNATTRIBUTED' } } },
    ] } } },
  ],
})

export async function getUndecidedBusinessView(db: Tx, userId: string): Promise<UndecidedBusinessView | null> {
  const pref = await db.userPreference.findUnique({ where: { userId }, select: { businessType: true } })
  const businessType = isBusinessType(pref?.businessType) ? pref.businessType : null
  if (!isBusiness(businessType)) return null
  const undecided = await db.transaction.findFirst({ where: undecidedWhere(userId), select: { id: true } })
  if (!undecided) return null
  const { rows, truncated } = await loadRows(db, userId)
  const totals = summarize(rows, businessType, truncated)
  if (!totals.some(t => t.undecidedLines > 0)) return null
  return { truncated, totals }
}
