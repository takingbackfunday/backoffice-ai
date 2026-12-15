import { getUserBusinessType } from '@/lib/business-type'
import { computeInvoiceTotals, deriveInvoiceStatus } from '@/lib/invoice-status'
import { money } from '@/lib/money'
import { lockedThrough } from '@/lib/period-locks/guard'
import { DomainError, invalid, missing } from './errors'
import { day, range, reviewScope, type Scope, type Tx } from './scope'
import { linked, loadRows, type BankRecord } from './records'
import { getObservedCoverage } from './observed-coverage'
import { requiresAdvanceRent } from '@/lib/deposits/service'

const properties = (userId: string, id?: string) =>
  ({ id, userId, type: 'PROPERTY', isActive: true, accountingRole: 'STANDARD' } as const)

type InvoiceFacts = Parameters<typeof deriveInvoiceStatus>[0]
export function chargeStatus(invoice: Omit<InvoiceFacts, 'lineItems'> & {
  lineItems: (InvoiceFacts['lineItems'][number] & { chargeType?: string | null; isTaxLine?: boolean })[]
}, today = new Date()) {
  const active = invoice.lineItems.filter(line => !line.forgivenAt)
  if (invoice.status === 'VOID' || invoice.status === 'DRAFT' || !active.some(line => line.chargeType === 'RENT')) {
    return 'NO_CHARGE_RECORDED'
  }
  if (active.some(line => line.chargeType !== 'RENT' || line.isTaxLine)) return 'MIXED_CHARGE_LINES'
  const status = deriveInvoiceStatus(invoice, today)
  return status === 'SENT' ? 'OPEN' : status === 'VOID' ? 'NO_CHARGE_RECORDED' : status
}

export async function rentBook(db: Tx, userId: string, scope: Pick<Scope, 'periodStart' | 'periodEnd'>,
  filter: { projectId?: string; unitLabel?: string; leaseId?: string } = {}) {
  const leases = await db.lease.findMany({
    where: {
      id: filter.leaseId, tenant: { userId }, status: { not: 'DRAFT' },
      startDate: { lt: range({ ...scope, accountIds: [] }).lt }, endDate: { gte: new Date(scope.periodStart) },
      unit: { unitLabel: filter.unitLabel, propertyProfile: {
        workspace: properties(userId, filter.projectId),
      } },
    },
    select: { id: true, currency: true, status: true, updatedAt: true, monthlyRent: true, securityDeposit: true,
      tenantId: true, startDate: true, endDate: true, tenant: { select: { name: true } },
      unit: { select: { id: true, unitLabel: true, propertyProfile: { select: {
        requireLastMonth: true, workspace: { select: { id: true, name: true } },
      } } } },
      invoices: {
        where: { status: { notIn: ['DRAFT', 'VOID'] }, period: { gte: scope.periodStart.slice(0, 7), lte: scope.periodEnd.slice(0, 7) },
          clientProfileId: null, applicantId: null, lineItems: { some: { chargeType: 'RENT', forgivenAt: null } } },
        select: { id: true, tenantId: true, invoiceNumber: true, currency: true, period: true, issueDate: true, dueDate: true, status: true, updatedAt: true,
          lineItems: { where: { forgivenAt: null }, select: { id: true, quantity: true, unitPrice: true, chargeType: true, isTaxLine: true }, orderBy: { id: 'asc' } },
          payments: { where: { voidedAt: null }, select: { id: true, amount: true, transactionId: true }, orderBy: { id: 'asc' } },
        }, orderBy: { id: 'asc' },
      },
    }, orderBy: { id: 'asc' },
  })
  return leases.map(lease => {
    const project = lease.unit.propertyProfile.workspace
    const charges = lease.invoices.flatMap(invoice => {
      if ((invoice.tenantId && invoice.tenantId !== lease.tenantId) || !invoice.period ||
        !/^\d{4}-(0[1-9]|1[0-2])$/.test(invoice.period) || invoice.period < day(lease.startDate).slice(0, 7) ||
        invoice.period > day(lease.endDate).slice(0, 7)) return []
      const { total, paid, balance } = computeInvoiceTotals(invoice)
      const status = chargeStatus(invoice)
      if (status === 'NO_CHARGE_RECORDED') return []
      return {
        invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, period: invoice.period, dueDate: day(invoice.dueDate),
        issueDate: day(invoice.issueDate), currency: invoice.currency, charged: total.toFixed(2), paid: paid.toFixed(2),
        outstanding: balance.toFixed(2), manualPayment: invoice.payments.some(p => !p.transactionId),
        status, overdue: status !== 'MIXED_CHARGE_LINES' && balance.gt(0) && day(invoice.dueDate) < day(new Date()),
      }
    })
    return { leaseId: lease.id, startDate: day(lease.startDate), endDate: day(lease.endDate),
      projectId: project.id, propertyName: project.name, unitId: lease.unit.id,
      unitLabel: lease.unit.unitLabel, tenantName: lease.tenant.name, currency: lease.currency, charges, lease }
  })
}
export type RentBook = Awaited<ReturnType<typeof rentBook>>
export function rentCandidates(rows: BankRecord[], book: RentBook, through: string | null) {
  const credits = rows.filter(r => r.amount.gt(0) && !r.splits.length && !linked(r) &&
    (!r.workspace || r.workspace.accountingRole === 'UNATTRIBUTED' ||
      (r.workspace.isActive && r.workspace.type === 'PROPERTY' && r.workspace.accountingRole === 'STANDARD')))
  const counts = new Map<string, number>()
  const amountKey = (r: BankRecord) => `${r.workspace?.accountingRole === 'STANDARD' ? r.workspaceId : ''}:${r.account.currency}:${r.amount}`
  for (const row of credits) counts.set(amountKey(row), (counts.get(amountKey(row)) ?? 0) + 1)
  return credits.flatMap(row => {
    const assigned = row.workspace?.accountingRole === 'STANDARD'
    const memo = /\b(deposit|security|kaution)\b/i.test(row.description)
    const options = book.flatMap(({ lease, charges, ...unit }) => {
      if (assigned && row.workspaceId !== unit.projectId) return []
      const sameCurrency = row.account.currency === unit.currency
      const unlocked = !through || day(row.date) > through
      const withinLease = unit.startDate <= day(row.date) && unit.endDate >= day(row.date)
      const advance = requiresAdvanceRent(lease.unit.propertyProfile.requireLastMonth, row.description)
      const common = [
        ...(!assigned ? ['NEEDS_ASSIGNMENT'] : []),
        ...(!withinLease ? ['OUTSIDE_LEASE'] : []),
        ...(memo ? ['MEMO_SUGGESTS_DEPOSIT'] : []),
        ...(counts.get(amountKey(row))! > 1 ? ['MULTIPLE_EQUAL_CREDITS'] : []),
        ...(!sameCurrency ? ['CURRENCY_MISMATCH'] : []),
        ...(!unlocked ? ['PERIOD_LOCKED'] : []),
      ]
      const open = charges.filter(c => money(c.outstanding).gt(0))
      const plausible = memo || /\b(rent|miete)\b/i.test(row.description) || row.amount.eq(lease.monthlyRent) ||
        (lease.securityDeposit && row.amount.eq(lease.securityDeposit)) ||
        open.some(c => row.amount.eq(c.outstanding) || (c.invoiceNumber && row.description.includes(c.invoiceNumber)))
      if (!plausible) return []
      return [{ ...unit, eligibleForDeposit: assigned && sameCurrency && unlocked && withinLease && !advance,
        conflicts: advance ? [...common, 'ADVANCE_RENT_REQUIRED'] : common,
        charges: open.map(charge => {
          const exact = sameCurrency && row.account.currency === charge.currency && row.amount.eq(charge.outstanding)
          const mixed = charge.status === 'MIXED_CHARGE_LINES'
          const locked = !!through && charge.issueDate <= through
          return { ...charge, exactRentMatch: exact, eligibleForRent: assigned && exact && unlocked && withinLease && !mixed && !locked,
            conflicts: [...common, ...(!row.amount.eq(charge.outstanding) ? ['AMOUNT_MISMATCH'] : []),
              ...(sameCurrency && row.account.currency !== charge.currency ? ['CURRENCY_MISMATCH'] : []),
              ...(mixed ? ['MIXED_CHARGE_LINES'] : []), ...(locked ? ['INVOICE_LOCKED'] : [])] }
        }),
      }]
    })
    return options.length ? [{ transactionId: row.id, date: day(row.date), amount: row.amount.toFixed(2),
      description: row.description, currency: row.account.currency, account: row.account.name,
      status: assigned ? 'COMPARE' : 'NEEDS_ASSIGNMENT', options }] : []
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
  const units = book.map(({ projectId, propertyName, unitLabel, unitId, leaseId, tenantName, charges, currency }) => ({
    projectId, propertyName, unitLabel, unitId, leaseId, tenantName, currency, charges,
    status: !charges.length ? 'NO_CHARGE_RECORDED' : charges.length === 1 ? charges[0].status : 'MULTIPLE_CHARGES',
  }))
  const matches = !query.leaseId && query.unitLabel ? await db.unit.findMany({
    where: { unitLabel: query.unitLabel, propertyProfile: { workspace: properties(userId, query.projectId) } },
    select: { id: true, unitLabel: true, propertyProfile: { select: { workspace: { select: { id: true, name: true } } } } },
    orderBy: { id: 'asc' },
  }) : []
  const ambiguous = matches.length > 1
  const coverage = scope ? await getObservedCoverage(db, userId, scope) : []
  const { rows, truncated } = scope && !ambiguous ? await loadRows(db, userId, scope) : { rows: [], truncated: false }
  const candidates = rentCandidates(rows, book, await lockedThrough(db, userId))
  return { status: ambiguous ? 'AMBIGUOUS_UNIT' : !scope ? 'SELECT_ACCOUNTS' : !units.some(u => u.charges.length) ? 'NO_CHARGE_RECORDED'
    : units.length === 1 ? units[0].status : 'CHECKED',
    unitChoices: matches.map(u => ({ unitId: u.id, unitLabel: u.unitLabel, projectId: u.propertyProfile.workspace.id,
      propertyName: u.propertyProfile.workspace.name })),
    units: ambiguous ? [] : units, coverage, candidates, truncated, periodMonth: query.periodMonth }
}
