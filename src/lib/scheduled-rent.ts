import type { Prisma } from '@/generated/prisma/client'
import { money, toDisplay, type Money } from './money'

/** Match the unit ledger's active statuses and fetchUnitSummaries' one lease per unit. */
export const currentLease = {
  where: { status: { in: ['ACTIVE', 'EXPIRING_SOON', 'MONTH_TO_MONTH'] } },
  orderBy: [{ startDate: 'desc' }, { id: 'asc' }],
  take: 1,
} satisfies Prisma.LeaseFindManyArgs

interface RentUnit {
  status: string
  leaseMonthlyRent: Money | number | null
  leaseCurrency: string | null
}

export function scheduledRent(units: RentUnit[]) {
  const totals = new Map<string, Money>()
  for (const { status, leaseMonthlyRent, leaseCurrency } of units) {
    if (status !== 'LEASED' || leaseMonthlyRent == null || !leaseCurrency) continue
    totals.set(leaseCurrency, money(totals.get(leaseCurrency)).plus(leaseMonthlyRent))
  }
  return totals
}

export function formatLeaseRent(amount: Money | number, currency: string) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: 0 })
    .format(toDisplay(amount))
}

export function formatScheduledRent(units: RentUnit[]) {
  return [...scheduledRent(units)].sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, amount]) => formatLeaseRent(amount, currency)).join(' · ') || '—'
}
