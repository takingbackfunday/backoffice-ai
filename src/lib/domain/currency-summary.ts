import { expandLedgerLine } from '@/lib/ledger/ledger-lines'
import { centsFromDecimal, centsToString } from '@/lib/tax-close/types'
import { getUserBusinessType, type BusinessType } from '@/lib/business-type'
import { isBusiness } from '@/lib/assignments'
import { day, ownedAccounts, type Scope, type Tx } from './scope'
import { loadRows, type BankRecord } from './records'
import { operatingLine } from './treatment'

export function summarize(rows: BankRecord[], businessType: BusinessType | null, truncated = false) {
  const totals = new Map<string, { inflow: number; outflow: number; count: number; personal: number; overhead: number;
    undecided: number; undecidedIn: number; undecidedOut: number; operatingIn: number; operatingOut: number }>()
  for (const row of rows) {
    const currency = row.account.currency
    const t = totals.get(currency) ?? { inflow: 0, outflow: 0, count: 0, personal: 0, overhead: 0, undecided: 0,
      undecidedIn: 0, undecidedOut: 0, operatingIn: 0, operatingOut: 0 }
    t.count++
    const splitMap = new Map(row.splits.map(s => [s.id, s]))
    const lines = expandLedgerLine({
      ...row, workspaceId: row.projectId, transactionId: row.id, date: day(row.date), amountCents: centsFromDecimal(row.amount),
      splits: row.splits.map(s => ({ ...s, workspaceId: s.projectId, amountCents: centsFromDecimal(s.amount) })),
    })
    for (const line of lines) {
      const split = line.splitId ? splitMap.get(line.splitId) : undefined
      const role = (split ?? row).project?.accountingRole
      const amount = line.amountCents
      if (amount > 0) t.inflow += amount
      else t.outflow -= amount
      if (isBusiness(businessType) && role === 'PERSONAL') { t.personal += amount; continue }
      if (isBusiness(businessType) && (!role || role === 'UNATTRIBUTED')) {
        t.undecided++
        if (amount > 0) t.undecidedIn += amount
        else t.undecidedOut -= amount
        continue
      }
      if (role === 'SHARED_OVERHEAD') t.overhead += amount
      if (!operatingLine(businessType, role, (split ? split.category : row.categoryRef)?.statementRole,
        !!row.securityDepositEvent && !row.securityDepositEvent.reversedAt)) continue
      if (amount > 0) t.operatingIn += amount
      else t.operatingOut -= amount
    }
    totals.set(currency, t)
  }
  return [...totals].map(([currency, t]) => ({
    currency, transactionCount: t.count, truncated,
    inflow: centsToString(t.inflow), outflow: centsToString(t.outflow), net: centsToString(t.inflow - t.outflow),
    personalNet: centsToString(t.personal), overheadNet: centsToString(t.overhead), undecidedLines: t.undecided,
    undecidedInflow: centsToString(t.undecidedIn), undecidedOutflow: centsToString(t.undecidedOut),
    assignedInflow: centsToString(t.operatingIn), assignedOutflow: centsToString(t.operatingOut),
  }))
}

export async function getPerCurrencySummary(db: Tx, userId: string, scope: Scope) {
  await ownedAccounts(db, userId, scope)
  const { rows, truncated } = await loadRows(db, userId, scope)
  return { totals: summarize(rows, await getUserBusinessType(userId, db), truncated), truncated }
}
