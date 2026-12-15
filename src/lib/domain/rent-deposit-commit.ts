import type { PrismaClient } from '@/generated/prisma/client'
import { getUserBusinessType } from '@/lib/business-type'
import { assertCashRowUnlinked } from '@/lib/cash-row-exclusivity'
import { advanceRent, loadDepositEvents, ownedDepositLease, verifyTimeline } from '@/lib/deposits/service'
import { rollDepositForward, type DepositEvent } from '@/lib/deposits/rollforward'
import { recalcInvoiceStatus } from '@/lib/invoice-status'
import { lockedThrough } from '@/lib/period-locks/guard'
import { TaxCloseServiceError } from '@/lib/tax-close/service'
import { centsFromDecimal, centsToString } from '@/lib/tax-close/types'
import { DomainError, invalid, missing, stale } from './errors'
import { rentBook, rentCandidates } from './rent-status'
import { linked, loadRows } from './records'
import { withReceipt, type Change, type Receipt } from './receipts'
import { checkScope, checkVersion, day, fingerprint, lockRows, reviewScope, version, type Tx } from './scope'
import type { RentInput, RentCommit } from './review-schemas'

const conflict = (message: string) => new DomainError(message, 409, 'INELIGIBLE_CREDIT')
const rentKey = (id: string) => `rent_credit:${id}`

function held(events: DepositEvent[]) {
  try {
    verifyTimeline(events)
    return centsToString(rollDepositForward(events, '0001-01-01', '9999-12-31').closingCents)
  } catch (error) {
    if (error instanceof TaxCloseServiceError) throw new DomainError(error.message, 409, 'DEPOSIT_TIMELINE')
    throw error
  }
}

async function rentalRow(db: Tx, userId: string, reviewId: string, transactionId: string) {
  if (await getUserBusinessType(userId, db) !== 'property') throw conflict('Rental decisions require Property.')
  const { scope } = await reviewScope(db, userId, reviewId)
  const [row] = (await loadRows(db, userId, undefined, [transactionId])).rows
  if (!row) throw missing()
  checkScope(row, scope)
  const through = await lockedThrough(db, userId)
  if (through && day(row.date) <= through) throw new DomainError('The bank date is locked.', 409, 'PERIOD_LOCKED')
  if (!row.amount.gt(0) || row.splits.length) throw conflict('Choose a positive, unsplit bank credit.')
  if (row.workspace?.accountingRole !== 'STANDARD' || row.workspace.type !== 'PROPERTY' || !row.workspace.isActive) {
    throw conflict('Assign this credit to an active property first.')
  }
  return { row, scope, through }
}

// Use the very same comparison as the queue, including other equal credits and
// all competing leases. Never trust a client-supplied amount, date or purpose.
export async function previewRentDecision(db: Tx, userId: string, reviewId: string, input: RentInput) {
  const { transactionId, purpose } = input
  const { row, scope, through } = await rentalRow(db, userId, reviewId, transactionId)
  if (linked(row)) throw conflict('This credit is already linked to a payment, bill or deposit.')
  const target = await db.lease.findFirst({
    where: { ...ownedDepositLease(userId), ...(purpose === 'RENT' ? { invoices: { some: { id: input.invoiceId } } } : { id: input.leaseId }) },
    select: { id: true, status: true },
  })
  if (!target) throw missing()
  if (target.status === 'DRAFT') throw conflict('This lease is still a draft.')
  const book = await rentBook(db, userId, scope, { projectId: row.workspaceId! })
  const unit = book.find(u => u.leaseId === target.id)
  if (!unit) throw conflict('Check the property assignment and lease dates.')
  const { rows, truncated } = await loadRows(db, userId, scope)
  if (truncated) throw conflict('Narrow the review before comparing credits.')
  const candidate = rentCandidates(rows, book, through).find(c => c.transactionId === row.id)
  const option = candidate?.options.find(o => o.leaseId === target.id)
  if (!option) throw conflict('This credit is no longer a candidate. Review the bank record.')
  const charge = input.purpose === 'RENT' ? option.charges.find(c => c.invoiceId === input.invoiceId) : undefined
  if (purpose === 'RENT' && !charge) throw conflict('No open, issued rent charge for this lease and period.')
  const conflicts = charge?.conflicts ?? option.conflicts
  if (charge ? !charge.eligibleForRent : !option.eligibleForDeposit) {
    throw conflict(conflicts.includes('CURRENCY_MISMATCH') ? 'The currencies do not match.'
      : conflicts.includes('INVOICE_LOCKED') ? 'The invoice date is locked.'
      : conflicts.includes('OUTSIDE_LEASE') ? 'The bank date is outside this lease.'
      : conflicts.includes('ADVANCE_RENT_REQUIRED') ? 'Review last month’s rent as advance rent.'
      : conflicts.includes('MIXED_CHARGE_LINES') ? 'This invoice includes other charges. Review it individually.'
      : 'The credit must match the exact outstanding rent balance.')
  }
  if (charge && row.invoicePayment) throw conflict('Review the existing voided payment link first.')
  const { leaseId, projectId, propertyName, unitLabel, unitId, currency, lease } = unit
  const events = await loadDepositEvents(db, userId, { leaseId })
  const amountCents = centsFromDecimal(row.amount)
  const date = day(row.date)
  const event: DepositEvent = { id: 'preview', transactionId, leaseId, workspaceId: projectId, amountCents,
    date, kind: 'HELD', currency, pairedEventId: null }
  // The legacy lease amount is a fallback, not an event to add to the first
  // receipt. Avoid silently replacing it with a different rollforward.
  const legacy = !events.length && lease.securityDeposit?.gt(0)
  if (!charge && (legacy || events.some(e => !e.cashValid || !e.propertyValid))) {
    throw conflict('Check the existing lease balance and deposit history before adding a receipt.')
  }
  const beforeBalance = legacy ? lease.securityDeposit!.toFixed(2) : held(events)
  const afterBalance = charge ? beforeBalance : held([...events, event])
  const warnings = !charge && advanceRent(amountCents, centsFromDecimal(lease.monthlyRent), row.description)
    ? ['ADVANCE_RENT_AS_DEPOSIT'] : []
  const itemKey = rentKey(transactionId)
  const state = await db.reviewItemState.findUnique({ where: { reviewId_itemKey: { reviewId, itemKey } } })
  const preview = { purpose, itemKey, transactionId, expectedVersion: version(row), leaseId, projectId, propertyName, unitLabel,
    unitId, date, account: row.account.name, description: row.description, currency, amount: row.amount.toFixed(2),
    invoiceId: charge?.invoiceId ?? null, charges: unit.charges, beforeBalance, afterBalance, warnings, conflicts,
    rentBefore: charge?.outstanding ?? null, rentAfter: charge ? '0.00' : null,
    effect: charge ? 'Record one payment. Deposit unchanged. No message.' : 'Record a refundable deposit. Rent unchanged. No message.' }
  return { ...preview, previewVersion: fingerprint({ userId, scope, preview, lease, events, state, candidate, through }) }
}

export async function markRentItem(tx: Tx, reviewId: string, transactionId: string, disposition: 'OPEN' | 'RESOLVED') {
  const itemKey = rentKey(transactionId)
  const data = { disposition, note: null, factsVersion: null }
  await tx.reviewItemState.upsert({ where: { reviewId_itemKey: { reviewId, itemKey } },
    create: { reviewId, itemKey, itemType: 'RENT_CREDIT_EXCEPTION', ...data }, update: data })
}

export function commitRentDecision(db: PrismaClient, userId: string, reviewId: string, input: RentCommit) {
  return withReceipt(db, userId, input.idempotencyKey, { reviewId, input }, async tx => {
    const { transactionId, purpose } = input
    if (purpose === 'REFUNDABLE_DEPOSIT' && input.confirmedRefundable !== true) throw invalid('Confirm refundability.')
    await lockRows(tx, userId, [transactionId])
    const p = await previewRentDecision(tx, userId, reviewId, input)
    if (p.previewVersion !== input.previewVersion || input.itemKey && input.itemKey !== p.itemKey ||
      input.expectedVersion?.updatedAt !== p.expectedVersion.updatedAt ||
      input.expectedVersion?.splitRevision !== p.expectedVersion.splitRevision) throw stale()
    await assertCashRowUnlinked(tx, transactionId)
    const amount = p.amount, date = new Date(p.date)
    const rent = input.purpose === 'RENT'
    const record = rent
      ? await tx.invoicePayment.create({ data: { transactionId, amount, paidDate: date, paymentMethod: 'BANK_TRANSFER', invoiceId: input.invoiceId } })
      : await tx.securityDepositEvent.create({ data: { transactionId, amount, date, kind: 'HELD', userId, leaseId: p.leaseId, workspaceId: p.projectId } })
    if (rent) await recalcInvoiceStatus(tx, input.invoiceId)
    await markRentItem(tx, reviewId, transactionId, 'RESOLVED')
    return { reviewId, actionType: rent ? 'RENT_PAYMENT_RECORD' : 'DEPOSIT_HELD_RECORD', targetIds: [transactionId, record.id],
      summary: `${p.propertyName} · ${p.unitLabel}: ${p.currency} ${amount} ${rent ? 'rent paid' : 'refundable deposit held; rent unchanged'}. No one was contacted.`,
      before: p, after: { recordId: record.id, held: p.afterBalance, outstanding: p.rentAfter, warnings: p.warnings } }
  })
}

export async function reverseRental(tx: Tx, userId: string, receipt: Receipt, reason: string, write: boolean): Promise<Change> {
  const p = receipt.beforeState as unknown as Awaited<ReturnType<typeof previewRentDecision>>
  const [transactionId, id] = receipt.targetIds
  const { reviewId } = receipt
  if (!reviewId || p.transactionId !== transactionId) throw stale()
  if (write) await lockRows(tx, userId, [transactionId])
  const { row, scope, through } = await rentalRow(tx, userId, reviewId, transactionId)
  checkVersion(row, p.expectedVersion)
  const [unit] = await rentBook(tx, userId, scope, { projectId: p.projectId, leaseId: p.leaseId })
  if (!unit || row.workspaceId !== p.projectId || unit.unitId !== p.unitId || row.bill ||
    unit.currency !== p.currency || row.account.currency !== p.currency || day(row.date) !== p.date || !row.amount.eq(p.amount)) throw stale()
  const unlink = { transactionId: null, reversedTransactionId: transactionId }
  let before: string, after: string
  if (p.invoiceId) {
    const charge = unit.charges.find(c => c.invoiceId === p.invoiceId)
    if (through && charge && charge.issueDate <= through) throw conflict('The invoice is locked.')
    if (!charge || charge.status !== 'PAID' || charge.outstanding !== '0.00' || charge.currency !== p.currency ||
      row.invoicePayment?.id !== id || row.securityDepositEvent ||
      !await tx.invoicePayment.findFirst({ where: { id, transactionId, invoiceId: p.invoiceId, amount: p.amount,
        paidDate: new Date(p.date), voidedAt: null } })) throw stale()
    before = charge.outstanding
    after = p.amount
    if (write) {
      await tx.invoicePayment.update({ where: { id, transactionId }, data: { ...unlink, voidedAt: new Date(), voidedBy: userId, voidReason: reason } })
      await recalcInvoiceStatus(tx, p.invoiceId)
    }
  } else {
    const events = await loadDepositEvents(tx, userId, { leaseId: p.leaseId })
    const event = events.find(e => e.id === id && e.transactionId === transactionId && e.kind === 'HELD')
    if (!event || !event.cashValid || !event.propertyValid || row.invoicePayment || event.date !== p.date) throw stale()
    before = held(events)
    after = held(events.filter(e => e.id !== id))
    if (write) await tx.securityDepositEvent.update({ where: { id, userId, transactionId },
      data: { ...unlink, reversedAt: new Date(), reversedBy: userId, reversalReason: reason } })
  }
  if (write) await markRentItem(tx, reviewId, transactionId, 'OPEN')
  return { reviewId, actionType: p.invoiceId ? 'RENT_PAYMENT_REVERSE' : 'DEPOSIT_HELD_REVERSE',
    targetIds: receipt.targetIds, summary: `${unit.propertyName} · ${unit.unitLabel}: ${p.invoiceId ? 'Rent outstanding' : 'Deposits held'} ${p.currency} ${before} → ${after}. Bank credit released.`,
    before: { balance: before, transactionId, id }, after: { balance: after, ...unlink } }
}
