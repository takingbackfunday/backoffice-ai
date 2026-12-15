import { getUserBusinessType } from '@/lib/business-type'
import { computeInvoiceTotals, deriveInvoiceStatus } from '@/lib/invoice-status'
import { money } from '@/lib/money'
import { lockedThrough } from '@/lib/period-locks/guard'
import { DomainError, invalid, missing } from './errors'
import { day, range, reviewScope, type Scope, type Tx } from './scope'
import { linked, loadRows, type BankRecord } from './records'
import { getObservedCoverage } from './observed-coverage'

export async function rentBook(db: Tx, userId: string, scope: Pick<Scope, 'periodStart' | 'periodEnd'>,
  filter: { projectId?: string; unitLabel?: string; leaseId?: string } = {}) {
  const leases = await db.lease.findMany({
    where: {
      id: filter.leaseId, tenant: { userId }, status: { not: 'DRAFT' },
      startDate: { lt: range({ ...scope, accountIds: [] }).lt }, endDate: { gte: new Date(scope.periodStart) },
      unit: { unitLabel: filter.unitLabel, propertyProfile: {
        workspace: { id: filter.projectId, userId, type: 'PROPERTY', isActive: true, accountingRole: 'STANDARD' },
      } },
    },
    select: { id: true, currency: true, status: true, updatedAt: true, monthlyRent: true, securityDeposit: true,
      unit: { select: { id: true, unitLabel: true, propertyProfile: { select: {
        requireLastMonth: true, workspace: { select: { id: true, name: true } },
      } } } },
      invoices: {
        where: { status: { notIn: ['DRAFT', 'VOID'] }, period: { gte: scope.periodStart.slice(0, 7), lte: scope.periodEnd.slice(0, 7) },
          lineItems: { some: { chargeType: 'RENT', forgivenAt: null } } },
        select: { id: true, invoiceNumber: true, currency: true, period: true, issueDate: true, dueDate: true, status: true, updatedAt: true,
          lineItems: { where: { forgivenAt: null }, select: { id: true, quantity: true, unitPrice: true, chargeType: true }, orderBy: { id: 'asc' } },
          payments: { where: { voidedAt: null }, select: { id: true, amount: true, transactionId: true }, orderBy: { id: 'asc' } },
        }, orderBy: { id: 'asc' },
      },
    }, orderBy: { id: 'asc' },
  })
  return leases.map(lease => {
    const project = lease.unit.propertyProfile.workspace
    const charges = lease.invoices.map(invoice => {
      const { total, paid, balance } = computeInvoiceTotals(invoice)
      const mixed = invoice.lineItems.some(i => i.chargeType !== 'RENT')
      const status = deriveInvoiceStatus(invoice)
      return {
        invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, period: invoice.period, dueDate: day(invoice.dueDate),
        issueDate: day(invoice.issueDate), currency: invoice.currency, charged: total.toFixed(2), paid: paid.toFixed(2),
        outstanding: balance.toFixed(2), manualPayment: invoice.payments.some(p => !p.transactionId),
        status: mixed ? 'MIXED_CHARGE_LINES' : status === 'SENT' ? 'OPEN' : status,
        overdue: !mixed && balance.gt(0) && day(invoice.dueDate) < day(new Date()),
      }
    })
    return { leaseId: lease.id, projectId: project.id, propertyName: project.name, unitId: lease.unit.id,
      unitLabel: lease.unit.unitLabel, currency: lease.currency, charges, lease }
  })
}
export type RentBook = Awaited<ReturnType<typeof rentBook>>
export function rentCandidates(rows: BankRecord[], book: RentBook, through: string | null) {
  const credits = rows.filter(r => r.amount.gt(0) && !r.splits.length && !linked(r) &&
    (!r.workspace || r.workspace.accountingRole === 'UNATTRIBUTED' ||
      (r.workspace.isActive && r.workspace.type === 'PROPERTY' && r.workspace.accountingRole === 'STANDARD')))
  const counts = new Map<string, number>()
  const amountKey = (r: BankRecord) => `${r.account.currency}:${r.amount}`
  for (const row of credits) counts.set(amountKey(row), (counts.get(amountKey(row)) ?? 0) + 1)
  return credits.flatMap(row => {
    const assigned = row.workspace?.accountingRole === 'STANDARD'
    const memo = /\b(deposit|security|kaution)\b/i.test(row.description)
    const options = book.flatMap(({ lease, charges, ...unit }) => {
      if (assigned && row.workspaceId !== unit.projectId) return []
      const sameCurrency = row.account.currency === unit.currency
      const unlocked = !through || day(row.date) > through
      const common = [
        ...(memo ? ['MEMO_SUGGESTS_DEPOSIT'] : []),
        ...(counts.get(amountKey(row))! > 1 ? ['MULTIPLE_EQUAL_CREDITS'] : []),
        ...(!sameCurrency ? ['CURRENCY_MISMATCH'] : []),
        ...(!unlocked ? ['PERIOD_LOCKED'] : []),
      ]
      const open = charges.filter(c => money(c.outstanding).gt(0))
      const plausible = memo || /\b(rent|miete)\b/i.test(row.description) || row.amount.eq(lease.monthlyRent) ||
        open.some(c => money(c.outstanding).eq(row.amount.toString()) || row.description.includes(c.invoiceNumber))
      if (!plausible) return []
      return [{ ...unit, eligibleForDeposit: assigned && sameCurrency && unlocked, conflicts: common,
        charges: open.map(charge => {
          const exact = sameCurrency && row.account.currency === charge.currency && row.amount.eq(charge.outstanding)
          const mixed = charge.status === 'MIXED_CHARGE_LINES'
          const locked = !!through && charge.issueDate <= through
          return { ...charge, exactRentMatch: exact, eligibleForRent: assigned && exact && unlocked && !mixed && !locked,
            conflicts: [...common, ...(!row.amount.eq(charge.outstanding) ? ['AMOUNT_MISMATCH'] : []),
              ...(row.account.currency !== charge.currency ? ['CURRENCY_MISMATCH'] : []),
              ...(mixed ? ['MIXED_CHARGE_LINES'] : []), ...(locked ? ['INVOICE_LOCKED'] : [])] }
        }),
      }]
    })
    return options.length ? [{ transactionId: row.id, status: assigned ? 'COMPARE' : 'NEEDS_ASSIGNMENT', options }] : []
  })
}

export async function getRentStatusAndCandidates(db: Tx, userId: string, query: {
  periodMonth: string; leaseId?: string; projectId?: string; unitLabel?: string; reviewId?: string; scope?: Scope
}) {
  if (await getUserBusinessType(userId, db) !== 'property') throw new DomainError('Rental review requires Property.')
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(query.periodMonth)) throw invalid('Choose a month.')
  const start = `${query.periodMonth}-01`
  const end = new Date(start)
  end.setUTCMonth(end.getUTCMonth() + 1, 0)
  const scope = query.reviewId ? (await reviewScope(db, userId, query.reviewId)).scope : query.scope
  if (scope && (scope.periodEnd < start || scope.periodStart > day(end))) throw invalid('Month outside the selected period.')
  const book = await rentBook(db, userId, { periodStart: start, periodEnd: day(end) }, query)
  if (query.leaseId && !book.length) throw missing()
  const units = book.map(({ projectId, propertyName, unitLabel, unitId, leaseId, charges }) => ({
    projectId, propertyName, unitLabel, unitId, leaseId, charges, status: charges.length ? 'RECORDED_CHARGES' : 'NO_CHARGE_RECORDED',
  }))
  const ambiguous = !!query.unitLabel && new Set(units.map(u => u.unitId)).size > 1
  const coverage = scope ? await getObservedCoverage(db, userId, scope) : []
  const { rows, truncated } = scope && !ambiguous ? await loadRows(db, userId, scope) : { rows: [], truncated: false }
  const candidates = rentCandidates(rows, book, await lockedThrough(db, userId))
  return { status: ambiguous ? 'AMBIGUOUS_UNIT' : !scope ? 'SELECT_ACCOUNTS' : !units.some(u => u.charges.length) ? 'NO_CHARGE_RECORDED' : 'CHECKED',
    units, coverage, candidates, truncated, periodMonth: query.periodMonth }
}
