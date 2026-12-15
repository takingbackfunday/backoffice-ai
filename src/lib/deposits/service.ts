import { randomUUID } from 'node:crypto'
import { z } from 'zod/v4'
import type { Prisma, PrismaClient } from '@/generated/prisma/client'
import { id } from '@/lib/mcp/finance-scope'
import { TaxCloseServiceError } from '@/lib/tax-close/service'
import { centsFromDecimal, centsToString } from '@/lib/tax-close/types'
import { DEPOSIT_KINDS, rollDepositForward, type DepositEvent } from './rollforward'
import { isSerializationConflict } from '@/lib/db-conflicts'
import { lockRows } from '@/lib/domain/scope'
import { assertCashRowUnlinked, CashRowConflictError } from '@/lib/cash-row-exclusivity'

export const depositLifecycleEnabled = () => process.env.DEPOSIT_LIFECYCLE_ENABLED === '1'
export const requiresAdvanceRent = (required: boolean, memo: string) =>
  required && /\blast\s+month(?:['’]s)?\s+rent\b/i.test(memo)
const cashKind = z.enum(['HELD', 'RETURNED'])
const common = { leaseId: id, date: z.iso.date(), amount: z.string().regex(/^(?:0|[1-9]\d{0,9})\.\d{2}$/), evidence: z.string().trim().min(1).max(500).optional() }
export const depositEventInput = z.discriminatedUnion('kind', [
  z.strictObject({ ...common, kind: cashKind, transactionId: id, confirmedRefundable: z.literal(true) }),
  z.strictObject({ ...common, kind: z.enum(['OPENING_BALANCE', 'RETAINED_AS_INCOME', 'APPLIED_TO_RENT']) }),
  z.strictObject({ ...common, kind: z.literal('TRANSFERRED_OUT'), successorLeaseId: id }),
])
export const depositRollforwardInput = z.strictObject({ leaseId: id, year: z.number().int().min(2000).max(2100) })
export const depositRollforwardOutput = z.strictObject({ leaseId: id, workspaceId: id, year: z.number().int(), currency: z.string(),
  source: z.enum(['events', 'lease']), openingBalance: z.string(), closingBalance: z.string(),
  activity: z.record(z.enum(DEPOSIT_KINDS), z.string()), eventCount: z.number().int(), warnings: z.array(z.string()) })

const notFound = () => new TaxCloseServiceError('Record not found.', 404)
const conflict = (message: string) => new TaxCloseServiceError(message, 409)
const day = (date: Date) => date.toISOString().slice(0, 10)
export const advanceRent = (amount: number, rent: number, description: string) =>
  (rent > 0 && [rent, rent * 2].includes(amount)) ||
  /\b(?:rent|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i.test(description)
type Tx = Prisma.TransactionClient
type Db = Pick<PrismaClient, '$transaction'>

export const ownedDepositLease = (userId: string) => ({ tenant: { userId }, unit: { propertyProfile: { workspace: { userId } } } })

const eventSelect = { id: true, leaseId: true, workspaceId: true, kind: true, amount: true, date: true, evidence: true,
  pairedEventId: true, transactionId: true, lease: { select: { currency: true, monthlyRent: true, unit: { select: { propertyProfile: { select: { workspaceId: true } } } } } },
  transaction: { select: { accountId: true, account: { select: { userId: true, currency: true } }, workspaceId: true, date: true, amount: true, description: true } },
} satisfies Prisma.SecurityDepositEventSelect

/** Checked values from the current ledger; no document/evidence is returned to MCP. */
export async function loadDepositEvents(tx: Tx, userId: string, scope: { leaseId?: string; workspaceId?: string | null } = {}) {
  const records = await tx.securityDepositEvent.findMany({ where: { userId, reversedAt: null, lease: ownedDepositLease(userId),
    ...(scope.leaseId && { leaseId: scope.leaseId }), ...(scope.workspaceId && { workspaceId: scope.workspaceId }) }, select: eventSelect,
    take: 20_001, orderBy: [{ date: 'asc' }, { id: 'asc' }] })
  if (records.length > 20_000) throw new TaxCloseServiceError('Too many deposit events to review without truncation.', 400)
  return records.map(record => {
    const { id, leaseId, workspaceId, kind, amount, date, pairedEventId, transactionId, lease, transaction, evidence } = record
    const event: DepositEvent = { id, leaseId, workspaceId, kind, amountCents: centsFromDecimal(amount),
      date: day(date), pairedEventId, transactionId, currency: lease.currency }
    const cash = transaction?.account.userId === userId ? transaction : null
    const cashValid = (kind !== 'HELD' && kind !== 'RETURNED') || Boolean(cash && day(cash.date) === event.date && cash.account.currency === event.currency &&
      (cash.workspaceId === null || cash.workspaceId === workspaceId) && centsFromDecimal(cash.amount) === event.amountCents * (kind === 'HELD' ? 1 : -1))
    return { ...event, evidence, accountId: cash?.accountId ?? null, cashValid, propertyValid: workspaceId === lease.unit.propertyProfile.workspaceId,
      advanceRentWarning: kind === 'HELD' && Boolean(cash && advanceRent(event.amountCents, centsFromDecimal(lease.monthlyRent), cash.description)) }
  })
}

async function requireLease(tx: Tx, userId: string, leaseId: string) {
  const lease = await tx.lease.findFirst({ where: { id: leaseId, ...ownedDepositLease(userId) }, select: {
    id: true, currency: true, status: true, startDate: true, endDate: true, securityDeposit: true, monthlyRent: true, replacesLeaseId: true,
    unit: { select: { propertyProfile: { select: { workspaceId: true, requireLastMonth: true } } } },
  } })
  if (!lease) throw notFound()
  return lease
}

export function verifyTimeline(events: readonly DepositEvent[]) {
  const opening = events.filter(event => event.kind === 'OPENING_BALANCE')
  if (opening.length > 1 || (opening.length && events.some(event => event.date < opening[0].date))) {
    throw conflict('Use one opening balance dated on or before any other deposit event.')
  }
  if (rollDepositForward(events, '0001-01-01', '9999-12-31').negativeDays.length) {
    throw conflict('This change would leave a negative deposit balance. Review opening balances and prior receipts first.')
  }
}

function mapConflict(error: unknown): never {
  if (error instanceof CashRowConflictError) throw new TaxCloseServiceError(error.message, 409, error.code)
  const code = error && typeof error === 'object' && 'code' in error ? error.code : null
  if (code === 'P2002' || isSerializationConflict(error)) throw conflict('Deposit history changed or this cash row is already linked. Refresh and try again.')
  throw error
}

export function depositService(db: Db) {
  async function write<T>(operation: (tx: Tx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try { return await db.$transaction(operation, { isolationLevel: 'Serializable' }) }
      catch (error) {
        if (attempt < 2 && isSerializationConflict(error)) continue
        return mapConflict(error)
      }
    }
  }

  async function rollforward(userId: string, { leaseId, year }: z.output<typeof depositRollforwardInput>, includeEvents = false) {
    if (!depositLifecycleEnabled()) throw notFound()
    return db.$transaction(async tx => {
      const lease = await requireLease(tx, userId, leaseId)
      const events = await loadDepositEvents(tx, userId, { leaseId })
      const from = `${year}-01-01`, through = `${year}-12-31`, openingDay = `${year - 1}-12-31`
      const legacyBalance = (date: string) => lease.status !== 'DRAFT' && day(lease.startDate) <= date && day(lease.endDate) >= date && lease.securityDeposit
        ? centsFromDecimal(lease.securityDeposit) : 0
      const result = rollDepositForward(events, from, through)
      const warnings = [
        ...(result.negativeDays.length ? ['Deposit history includes a negative balance.'] : []),
        ...(events.some(event => event.date <= through && (!event.cashValid || !event.propertyValid)) ? ['A deposit link no longer agrees with its property or cash row.'] : []),
        ...(events.some(event => event.date >= from && event.date <= through && event.advanceRentWarning) ?
          ['ADVANCE_RENT_AS_DEPOSIT: Some held deposits resemble rent. Confirm they are refundable rather than advance rent.'] : []),
      ]
      const summary = depositRollforwardOutput.parse({ leaseId, workspaceId: lease.unit.propertyProfile.workspaceId, year, currency: lease.currency,
        source: events.length ? 'events' : 'lease', openingBalance: centsToString(events.length ? result.openingCents : legacyBalance(openingDay)),
        closingBalance: centsToString(events.length ? result.closingCents : legacyBalance(through)),
        activity: Object.fromEntries(DEPOSIT_KINDS.map(kind => [kind, centsToString(result.activity[kind])])),
        eventCount: events.filter(event => event.date >= from && event.date <= through).length, warnings })
      return { ...summary, ...(includeEvents && { events: events.filter(event => event.date >= from && event.date <= through) }) }
    }, { isolationLevel: 'RepeatableRead' })
  }

  async function create(userId: string, input: z.output<typeof depositEventInput>) {
    if (!depositLifecycleEnabled()) throw notFound()
    const amountCents = centsFromDecimal(input.amount)
    if (!amountCents || (input.kind === 'OPENING_BALANCE' && !input.evidence)) throw new TaxCloseServiceError('A positive amount and opening-balance evidence are required.', 400)
    return write(async tx => {
      const lease = await requireLease(tx, userId, input.leaseId)
      if (lease.status === 'DRAFT') throw conflict('Deposit events require a non-draft lease.')
      const { workspaceId, requireLastMonth } = lease.unit.propertyProfile
      const date = new Date(`${input.date}T00:00:00Z`)
      const eventId = randomUUID()
      const event = { id: eventId, date: input.date, kind: input.kind, leaseId: lease.id, workspaceId, amountCents, currency: lease.currency,
        transactionId: 'transactionId' in input ? input.transactionId : null, pairedEventId: null } satisfies DepositEvent
      const warnings: string[] = []
      if (input.kind === 'HELD' || input.kind === 'RETURNED') {
        const source = await tx.transaction.findFirst({ where: { id: input.transactionId, account: { userId }, splits: { none: {} },
          OR: [{ workspaceId: null }, { workspace: { userId, type: 'PROPERTY', isActive: true, accountingRole: 'STANDARD' } }] }, select: {
          date: true, amount: true, description: true, workspaceId: true, account: { select: { currency: true } },
        } })
        if (!source) throw notFound()
        await lockRows(tx, userId, [input.transactionId])
        // One cash row cannot back multiple obligations (InvoicePayment / deposit / Bill).
        await assertCashRowUnlinked(tx, input.transactionId)
        if (day(source.date) !== input.date || source.account.currency !== lease.currency ||
          (source.workspaceId !== null && source.workspaceId !== workspaceId) || centsFromDecimal(source.amount) !== amountCents * (input.kind === 'HELD' ? 1 : -1)) {
          throw conflict('The cash row must match the lease property, date, currency, sign and full amount.')
        }
        if (input.kind === 'HELD') {
          if (requiresAdvanceRent(requireLastMonth, source.description)) throw conflict('The memo describes last month’s rent required by this property. Review as advance rent, not a refundable deposit.')
          const rent = centsFromDecimal(lease.monthlyRent)
          if (advanceRent(amountCents, rent, source.description)) {
            warnings.push('ADVANCE_RENT_AS_DEPOSIT')
          }
        }
      }
      const data = { id: eventId, userId, leaseId: lease.id, workspaceId, kind: input.kind, date, amount: input.amount,
        evidence: input.evidence, transactionId: event.transactionId }
      verifyTimeline([...await loadDepositEvents(tx, userId, { leaseId: lease.id }), event])
      if (input.kind === 'TRANSFERRED_OUT') {
        const successor = await requireLease(tx, userId, input.successorLeaseId)
        if (successor.status === 'DRAFT' || successor.replacesLeaseId !== lease.id || successor.currency !== lease.currency) {
          throw conflict('A transfer must go to this lease’s non-draft renewal in the same currency.')
        }
        const pairedEventId = randomUUID()
        const incoming = { ...event, id: pairedEventId, kind: 'TRANSFERRED_IN' as const, leaseId: successor.id,
          workspaceId: successor.unit.propertyProfile.workspaceId, pairedEventId: eventId }
        verifyTimeline([...await loadDepositEvents(tx, userId, { leaseId: successor.id }), incoming])
        await tx.securityDepositEvent.createMany({ data: [{ ...data, pairedEventId }, { ...data, id: incoming.id,
          leaseId: incoming.leaseId, workspaceId: incoming.workspaceId, kind: incoming.kind, pairedEventId: eventId }] })
      } else await tx.securityDepositEvent.create({ data })
      return { id: eventId, warnings }
    })
  }

  async function remove(userId: string, eventId: string) {
    if (!depositLifecycleEnabled()) throw notFound()
    return write(async tx => {
      const event = await tx.securityDepositEvent.findFirst({ where: { id: eventId, userId, reversedAt: null, lease: ownedDepositLease(userId) },
        select: { id: true, leaseId: true, pairedEventId: true } })
      if (!event) throw notFound()
      if (await tx.reviewReceipt.findFirst({ where: { userId, actionType: 'DEPOSIT_HELD_RECORD', targetIds: { has: event.id } } })) {
        throw conflict('Correct this event from its review receipt.')
      }
      const paired = event.pairedEventId ? await tx.securityDepositEvent.findFirst({ where: { id: event.pairedEventId,
        userId, pairedEventId: event.id, lease: ownedDepositLease(userId) }, select: { id: true, leaseId: true } }) : null
      if (event.pairedEventId && !paired) throw conflict('The transfer pair cannot be verified.')
      const ids = paired ? [event.id, paired.id] : [event.id]
      for (const leaseId of new Set(paired ? [event.leaseId, paired.leaseId] : [event.leaseId])) {
        verifyTimeline((await loadDepositEvents(tx, userId, { leaseId })).filter(event => !ids.includes(event.id)))
      }
      await tx.securityDepositEvent.deleteMany({ where: { userId, id: { in: ids } } })
      return { id: event.id, deleted: true as const }
    })
  }
  return { rollforward, create, remove }
}
