import { day, ownedAccounts, range, type Scope, type Tx } from './scope'

export const reconciliationNote = 'Observed from bank records. Statement reconciliation is separate in Tax Close.'
export async function getObservedCoverage(db: Tx, userId: string, scope: Scope, today = day(new Date())) {
  const accounts = await ownedAccounts(db, userId, scope)
  const where = { accountId: { in: scope.accountIds }, account: { userId } }
  const period = await db.transaction.groupBy({
    by: ['accountId'], where: { ...where, date: range(scope) }, _count: true, _min: { date: true }, _max: { date: true },
  })
  const overall = await db.transaction.groupBy({ by: ['accountId'], where, _max: { date: true } })
  const until = today < scope.periodEnd ? today : scope.periodEnd
  return accounts.map(account => {
    const observed = period.find(p => p.accountId === account.id)
    const latest = overall.find(p => p.accountId === account.id)?._max.date
    const last = observed?._max.date ? day(observed._max.date) : null
    return {
      accountId: account.id, accountName: account.name, currency: account.currency,
      rowCountInPeriod: observed?._count ?? 0, earliestTxDateInPeriod: observed?._min.date ? day(observed._min.date) : null,
      latestTxDateInPeriod: last, latestTxDateOverall: latest ? day(latest) : null,
      lastImportAt: account.lastImportAt?.toISOString() ?? null, hasZeroRowsInPeriod: !observed,
      hasTrailingGap: until >= scope.periodStart && (!last || last < until), reconciliationNote,
    }
  })
}
