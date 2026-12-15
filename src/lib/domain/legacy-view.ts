import type { Prisma } from '@/generated/prisma/client'
import { isBusiness } from '@/lib/assignments'
import { isBusinessType, type BusinessType } from '@/lib/business-type'
import { loadRows } from './records'
import { summarize } from './currency-summary'
import { missing } from './errors'
import type { Tx } from './scope'

/** Temporary, display-only legacy cohort snapshot. Never use these totals in
 * operating measures, exports, matching, P&L or tax math. */
export interface LegacyViewState {
  legacy: boolean
  active: boolean
  acknowledgedAt: string | null
  businessType: BusinessType | null
  truncated: boolean
  totals: ReturnType<typeof summarize>
}

const inactive = (acknowledgedAt: string | null, businessType: BusinessType | null, legacy = false): LegacyViewState => ({
  legacy, active: false, acknowledgedAt, businessType, truncated: false, totals: [],
})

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

async function legacyPref(db: Tx, userId: string) {
  const pref = await db.userPreference.findUnique({ where: { userId }, select: {
    businessType: true, legacyDualView: true, legacyDualViewAcknowledgedAt: true,
  } })
  const businessType = isBusinessType(pref?.businessType) ? pref.businessType : null
  const legacy = pref?.legacyDualView === true && isBusiness(businessType)
  return { pref, businessType, legacy, acknowledgedAt: pref?.legacyDualViewAcknowledgedAt?.toISOString() ?? null }
}

/** Cheap check for pages that only need whether the transitional notice is live. */
export async function isLegacyDualViewActive(db: Tx, userId: string): Promise<boolean> {
  const { legacy, businessType, acknowledgedAt } = await legacyPref(db, userId)
  if (!legacy || !businessType || acknowledgedAt) return false
  const row = await db.transaction.findFirst({ where: undecidedWhere(userId), select: { id: true } })
  return !!row
}

export async function getLegacyView(db: Tx, userId: string): Promise<LegacyViewState> {
  const { businessType, legacy, acknowledgedAt } = await legacyPref(db, userId)
  if (!legacy || !businessType) return inactive(acknowledgedAt, businessType)
  if (acknowledgedAt) return inactive(acknowledgedAt, businessType, true)
  const undecided = await db.transaction.findFirst({ where: undecidedWhere(userId), select: { id: true } })
  if (!undecided) return inactive(null, businessType, true)

  const { rows, truncated } = await loadRows(db, userId)
  const totals = summarize(rows, businessType, truncated)
  const hasUndecided = totals.some(t => t.undecidedLines > 0)
  // Auto-retire when no undecided business rows remain or after acknowledgement.
  return { legacy: true, active: hasUndecided, acknowledgedAt, businessType, truncated, totals }
}

/** D: show Undecided $ to every business owner with undecided rows. Legacy
 * owners also receive the Bank vs Business overview while the marker is live;
 * after acknowledgement/retirement they fall back to the generic Undecided notice. */
export async function getBusinessView(db: Tx, userId: string): Promise<LegacyViewState | null> {
  const { businessType, legacy, acknowledgedAt } = await legacyPref(db, userId)
  if (!isBusiness(businessType)) return null
  if (legacy && !acknowledgedAt) {
    const view = await getLegacyView(db, userId)
    if (view.active) return view
  }
  const undecided = await db.transaction.findFirst({ where: undecidedWhere(userId), select: { id: true } })
  if (!undecided) return null
  const { rows, truncated } = await loadRows(db, userId)
  const totals = summarize(rows, businessType, truncated)
  if (!totals.some(t => t.undecidedLines > 0)) return null
  return { legacy: false, active: true, acknowledgedAt: null, businessType, truncated, totals }
}

export async function acknowledgeLegacyView(db: Tx, userId: string): Promise<LegacyViewState> {
  const { legacy, businessType } = await legacyPref(db, userId)
  if (!legacy || !isBusiness(businessType)) throw missing()
  await db.userPreference.update({
    where: { userId },
    data: { legacyDualViewAcknowledgedAt: new Date() },
  })
  return getLegacyView(db, userId)
}
