import { randomUUID } from 'node:crypto'
import { afterAll, expect, it } from 'vitest'
import { db, owner } from './postgres-fixture'
import { buildReminderDraft, getInvoiceCandidateCredits, listOpenClientInvoices } from './invoice-followup'

afterAll(() => db.$disconnect())

const now = new Date('2026-12-16T12:00:00Z')

async function followupFixture() {
  const f = await owner('freelance')
  const ws = (name: string, role?: 'STANDARD' | 'PERSONAL' | 'SHARED_OVERHEAD' | 'UNATTRIBUTED') =>
    db.workspace.create({ data: { userId: f.userId, type: 'CLIENT', name, slug: name.toLowerCase(),
      ...(role && { accountingRole: role }) } })
  const [acme, other, personal, overhead, legacy] = await Promise.all([
    ws('Acme'), ws('Other'), ws('Personal', 'PERSONAL'), ws('Overhead', 'SHARED_OVERHEAD'), ws('Legacy', 'UNATTRIBUTED'),
  ])
  const acmeProfile = await db.clientProfile.create({ data: {
    workspaceId: acme.id, company: 'Acme Ltd', contactName: 'Jane Doe', email: 'jane@example.com',
  } })
  const otherProfile = await db.clientProfile.create({ data: { workspaceId: other.id, company: 'Other Co' } })
  const invoice = await db.invoice.create({ data: {
    clientProfileId: acmeProfile.id, invoiceNumber: 'INV-0042', status: 'SENT',
    issueDate: new Date('2026-11-01'), dueDate: new Date('2026-11-30'), currency: 'USD',
    lineItems: { create: { description: 'Consulting', quantity: 1, unitPrice: '1000.00' } },
  } })
  await db.invoicePayment.create({ data: { invoiceId: invoice.id, amount: '250.00',
    paidDate: new Date('2026-12-05') } })
  const paidInvoice = await db.invoice.create({ data: {
    clientProfileId: acmeProfile.id, invoiceNumber: 'INV-0043', status: 'SENT',
    issueDate: new Date('2026-11-01'), dueDate: new Date('2026-11-30'), currency: 'USD',
    lineItems: { create: { description: 'Paid work', quantity: 1, unitPrice: '100.00' } },
  } })
  await db.invoicePayment.create({ data: { invoiceId: paidInvoice.id, amount: '100.00',
    paidDate: new Date('2026-12-05') } })
  const draftInvoice = await db.invoice.create({ data: {
    clientProfileId: acmeProfile.id, invoiceNumber: 'INV-0044', status: 'DRAFT',
    dueDate: new Date('2026-12-31'), currency: 'USD',
    lineItems: { create: { description: 'Draft work', quantity: 1, unitPrice: '100.00' } },
  } })
  const row = (amount: string, date: string, extra: Record<string, unknown> = {}) => db.transaction.create({
    data: { accountId: f.checking.id, date: new Date(date), rawData: {}, description: 'Bank entry',
      amount, duplicateHash: randomUUID(), ...extra },
  })
  const assigned = await row('300.00', '2026-12-10', { description: 'Acme transfer', workspaceId: acme.id })
  const otherClient = await row('750.00', '2026-12-10', { description: 'Other client', workspaceId: other.id })
  const personalRow = await row('750.00', '2026-12-11', { description: 'Gift', workspaceId: personal.id })
  const overheadRow = await row('750.00', '2026-12-11', { description: 'Refund', workspaceId: overhead.id })
  const ambiguousExact = await row('750.00', '2026-12-12', { description: 'Bank credit' })
  const ambiguousRef = await row('500.00', '2026-12-13', { description: 'Payment for INV-0042', workspaceId: legacy.id })
  const unrelated = await row('42.00', '2026-12-14', { description: 'Coffee refund' })
  const split = await row('750.00', '2026-12-15', { description: 'Split credit',
    splits: { create: [{ userId: f.userId, workspaceId: acme.id, amount: '750.00' }] } })
  const linkedTx = await row('750.00', '2026-12-15', { description: 'Already recorded', workspaceId: acme.id })
  // Link via a separate settled invoice so the follow-up target keeps a
  // 750.00 balance (a payment on the target would change its totals).
  const linkedInvoice = await db.invoice.create({ data: {
    clientProfileId: acmeProfile.id, invoiceNumber: 'INV-0099', status: 'SENT',
    issueDate: new Date('2026-11-01'), dueDate: new Date('2026-11-30'), currency: 'USD',
    lineItems: { create: { description: 'Settled', quantity: 1, unitPrice: '750.00' } },
  } })
  await db.invoicePayment.create({ data: { invoiceId: linkedInvoice.id, amount: '750.00',
    paidDate: new Date('2026-12-15'), transactionId: linkedTx.id } })
  const eur = await f.account('Savings', 'EUR')
  const eurTx = await db.transaction.create({ data: { accountId: eur.id, date: new Date('2026-12-10'),
    rawData: {}, description: 'Euro credit', amount: '750.00', workspaceId: acme.id, duplicateHash: randomUUID() } })
  const scope = { accountIds: [f.checking.id, eur.id], periodStart: '2026-12-01', periodEnd: '2026-12-31' }
  return { ...f, acme, other, personal, overhead, legacy, acmeProfile, otherProfile, invoice, paidInvoice,
    draftInvoice, assigned, otherClient, personalRow, overheadRow, ambiguousExact, ambiguousRef, unrelated,
    split, linkedTx, eurTx, scope }
}

it('lists only same-client and objectively-plausible ambiguous credits; excludes the rest', async () => {
  const fx = await followupFixture()
  const txBefore = await db.transaction.count({ where: { account: { userId: fx.userId } } })
  const result = await getInvoiceCandidateCredits(db, fx.userId, fx.invoice.id, fx.scope, now)
  expect(result.invoice).toMatchObject({ invoiceNumber: 'INV-0042', status: 'PARTIAL',
    total: '1000.00', paid: '250.00', balance: '750.00', issued: true, canDraft: true, overdue: true })
  const byId = new Map(result.candidates.map(c => [c.id, c]))
  expect(byId.get(fx.assigned.id)?.assignment).toBe('ASSIGNED_TO_CLIENT')
  expect(byId.get(fx.ambiguousExact.id)?.assignment).toBe('AMBIGUOUS_UNASSIGNED')
  expect(byId.get(fx.ambiguousExact.id)?.exactBalanceMatch).toBe(true)
  expect(byId.get(fx.ambiguousRef.id)?.referencesInvoice).toBe(true)
  expect([...byId.keys()].sort()).toEqual([fx.assigned.id, fx.ambiguousExact.id, fx.ambiguousRef.id].sort())
  expect(result.ambiguousCount).toBe(2)
  expect(result.excluded).toMatchObject({ linked: 1, split: 1, currency: 1, personalOrOverhead: 2,
    otherProject: 1, unassigned: 1, total: 7 })
  expect(await db.transaction.count({ where: { account: { userId: fx.userId } } })).toBe(txBefore)
  expect(await db.invoicePayment.count({ where: { invoiceId: fx.invoice.id } })).toBe(1)
})

it('builds a DRAFT_NOT_SENT draft and refuses draft/paid invoices', async () => {
  const fx = await followupFixture()
  const draft = await buildReminderDraft(db, fx.userId, fx.invoice.id, fx.scope, now)
  expect(draft.status).toBe('DRAFT_NOT_SENT')
  expect(draft.recipientEmail).toBe('jane@example.com')
  expect(draft.subject).toContain('INV-0042')
  expect(draft.body).toContain('750.00')
  expect(draft.candidateCredits.length).toBeGreaterThan(0)
  const paid = await getInvoiceCandidateCredits(db, fx.userId, fx.paidInvoice.id, fx.scope, now)
  expect(paid.invoice.canDraft).toBe(false)
  await expect(buildReminderDraft(db, fx.userId, fx.paidInvoice.id, fx.scope, now))
    .rejects.toMatchObject({ status: 409 })
  const draftOnly = await getInvoiceCandidateCredits(db, fx.userId, fx.draftInvoice.id, fx.scope, now)
  expect(draftOnly.invoice).toMatchObject({ status: 'DRAFT', issued: false, canDraft: false })
  await expect(buildReminderDraft(db, fx.userId, fx.draftInvoice.id, fx.scope, now))
    .rejects.toMatchObject({ status: 409 })
})

it('scopes to the owner, requires Freelance, and lists open invoices', async () => {
  const fx = await followupFixture()
  const other = await owner('freelance')
  await expect(getInvoiceCandidateCredits(db, other.userId, fx.invoice.id, fx.scope, now))
    .rejects.toMatchObject({ status: 404 })
  const property = await owner('property')
  await expect(getInvoiceCandidateCredits(db, property.userId, fx.invoice.id, fx.scope, now))
    .rejects.toMatchObject({ status: 409 })
  const open = await listOpenClientInvoices(db, fx.userId, now)
  expect(open.invoices.map(i => i.id)).toEqual([fx.invoice.id])
  expect(open.invoices[0]).toMatchObject({ balance: '750.00', clientName: 'Acme Ltd' })
})

it('rejects unowned scope accounts', async () => {
  const fx = await followupFixture()
  const other = await owner('freelance')
  await expect(getInvoiceCandidateCredits(db, fx.userId, fx.invoice.id,
    { ...fx.scope, accountIds: [other.checking.id] }, now)).rejects.toMatchObject({ status: 404 })
})
