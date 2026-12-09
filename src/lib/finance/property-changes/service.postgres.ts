import { randomUUID } from 'node:crypto'
import { PrismaPg } from '@prisma/adapter-pg'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { PrismaClient } from '@/generated/prisma/client'
import { LIFETIME_MS, QUOTA, QUOTA_WINDOW_MS, readPayload } from './policy'
import { propertyChanges as createPropertyChanges } from './service'

// Only included by the opt-in config, which validates the explicit URL.
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.PROPERTY_CHANGES_TEST_DATABASE_URL! }) })
const date = new Date('2026-11-02T12:00:00.000Z')
const base = new Date('2026-11-28T12:00:00.000Z').getTime()
let now: number
const clock = () => new Date(now)
const changes = createPropertyChanges(db, clock)

async function seed() {
  const token = randomUUID()
  const userId = `owner-${token}`, foreign = `other-${token}`
  const institution = await db.institutionSchema.create({ data: { name: 'Test institution', country: 'US', csvMapping: {} } })
  const account = (owner: string, name: string, currency: string) => db.account.create({
    data: { userId: owner, name, currency, type: 'CHECKING', institutionSchemaId: institution.id },
  })
  const [eur, otherAccount] = await Promise.all([account(userId, 'EUR test', 'EUR'), account(foreign, 'Foreign account', 'USD')])
  const project = (owner: string, name: string, isActive = true) => db.workspace.create({ data: { userId: owner, name, slug: name, type: 'PROPERTY', isActive } })
  const [rockbluff, business, inactive, foreignProject] = await Promise.all([
    project(userId, 'Rockbluff'), project(userId, 'Business'), project(userId, 'Old project', false), project(foreign, 'Foreign project'),
  ])
  const [a, b, c, other] = ['a', 'b', 'c', 'other'].map(suffix => `${token}-${suffix}`)
  const transaction = (id: string, accountId: string, rest: Record<string, unknown> = {}) => ({
    id, accountId, date, description: 'Sensitive full description', notes: 'Sensitive notes', amount: '-20.00',
    duplicateHash: id, tags: ['test'], rawData: { private: 'Sensitive bank payload' }, ...rest,
  })
  await db.transaction.createMany({ data: [
    transaction(a, eur.id, { workspaceId: business.id }),
    transaction(b, eur.id, { workspaceId: rockbluff.id }),
    transaction(c, eur.id, { workspaceId: null }),
    transaction(other, otherAccount.id, { workspaceId: foreignProject.id }),
  ] })
  const close = await db.taxClose.create({
    data: { userId, workspaceId: null, taxYear: 2026, filingOwner: null, accountIds: [eur.id], status: 'DRAFT' },
  })
  const set = await db.allocationSet.create({
    data: {
      userId, closeId: close.id, transactionId: a, version: 1, isActive: true, currency: 'EUR', sourceAmount: '-20.00',
      lines: { create: [{
        userId, amount: '-20.00', treatment: 'EXPENSE', workspaceId: business.id, sortOrder: 0,
      }] },
    },
  })
  return { token, userId, foreign, eur, otherAccount, rockbluff, business, inactive, foreignProject, a, b, c, other, close, set }
}

let f: Awaited<ReturnType<typeof seed>>
beforeEach(async () => { now = base; f = await seed() })
afterAll(() => db.$disconnect())

function previewArgs(transactionId = f.a, projectId: string | null = f.rockbluff.id) {
  return { transactionId, projectId }
}
function preview(args = previewArgs()) { return changes.preview(f.userId, args) }
async function pending(args = previewArgs()) { return (await preview(args)).intentId }
async function audit(id: string) { return db.propertyChangeIntent.findUniqueOrThrow({ where: { id } }) }
async function ledger() { return db.transaction.findMany({ where: { account: { userId: f.userId } }, orderBy: { id: 'asc' } }) }

it('stages the exact move, shows no-side-effects and close impact, then applies only workspaceId', async () => {
  const original = await ledger()
  const result = await preview()
  expect(result).toMatchObject({
    intentId: expect.any(String), before: { projectId: f.business.id, projectName: 'Business' },
    after: { projectId: f.rockbluff.id, projectName: 'Rockbluff' },
    transactionId: f.a, accountLabel: 'EUR test', date: '2026-11-02', amount: '-20.00', currency: 'EUR',
    sideEffects: 'none: invoice matching is not run',
    closeImpact: [{ closeId: f.close.id, taxYear: 2026, allocationProjects: [{ projectId: f.business.id, projectName: 'Business' }] }],
    reviewPath: expect.stringContaining('/transactions/property-changes/'),
  })
  expect(JSON.stringify(result)).not.toContain('Sensitive')
  expect(await ledger()).toEqual(original)
  const stored = await audit(result.intentId)
  expect(readPayload(stored)).toMatchObject({ transactionId: f.a, before: result.before, after: result.after })
  expect(readPayload(stored).closeImpact).toEqual(result.closeImpact)

  now += 1_000
  const applied = await changes.applyWithApproval(f.userId, result.intentId, {
    channel: 'mcp_elicitation', clientName: 'test-client', clientVersion: '1.2.3',
  })
  expect(applied).toMatchObject({
    status: 'applied', intentId: result.intentId, receiptId: result.intentId,
    before: { projectId: f.business.id, projectName: 'Business' },
    after: { projectId: f.rockbluff.id, projectName: 'Rockbluff' },
    approvalChannel: 'mcp_elicitation', resolvedAt: clock().toISOString(),
  })
  const afterLedger = await ledger()
  expect(afterLedger[0]).toMatchObject({ id: f.a, workspaceId: f.rockbluff.id })
  expect({ ...afterLedger[0], workspaceId: original[0].workspaceId, updatedAt: original[0].updatedAt }).toEqual(original[0])
  expect(await db.propertyChangeIntent.findUniqueOrThrow({ where: { id: result.intentId } }))
    .toMatchObject({ state: 'APPLIED', approvalChannel: 'mcp_elicitation', elicitationClientName: 'test-client', elicitationClientVersion: '1.2.3' })
  // No invoice side effects, allocation untouched.
  expect(await db.invoicePayment.count({ where: { transactionId: f.a } })).toBe(0)
  expect(await db.invoicePaymentSuggestion.count({ where: { transactionId: f.a } })).toBe(0)
  const allocation = await db.allocationSet.findUniqueOrThrow({ where: { id: f.set.id }, include: { lines: true } })
  expect(allocation.lines).toHaveLength(1)
  expect(allocation.lines[0].workspaceId).toBe(f.business.id)
  // Replay returns the stored receipt without rewriting.
  const edited = await db.transaction.update({ where: { id: f.a }, data: { description: 'Later edit' } })
  now += LIFETIME_MS
  expect(await changes.applyWithApproval(f.userId, result.intentId, { channel: 'browser' })).toMatchObject({ status: 'applied', receiptId: result.intentId })
  expect((await ledger())[0].description).toBe(edited.description)
})

it('clears and sets projects, and rejects exact no-ops without storing an intent', async () => {
  const cleared = await preview(previewArgs(f.b, null))
  expect(cleared.after).toEqual({ projectId: null, projectName: null })
  await changes.applyWithApproval(f.userId, cleared.intentId, { channel: 'browser' })
  expect((await ledger()).find(row => row.id === f.b)?.workspaceId).toBeNull()

  const set = await preview(previewArgs(f.c, f.rockbluff.id))
  await changes.applyWithApproval(f.userId, set.intentId, { channel: 'mcp_elicitation' })
  expect((await ledger()).find(row => row.id === f.c)?.workspaceId).toBe(f.rockbluff.id)

  const before = await db.propertyChangeIntent.count({ where: { userId: f.userId } })
  await expect(preview(previewArgs(f.c, f.rockbluff.id))).rejects.toMatchObject({ status: 400 })
  await expect(preview(previewArgs(f.a, f.business.id))).rejects.toMatchObject({ status: 400 })
  expect(await db.propertyChangeIntent.count({ where: { userId: f.userId } })).toBe(before)
})

it('rejects missing, foreign and inactive targets and rows uniformly', async () => {
  const unavailable = { status: 404, message: 'Record not found.' }
  for (const args of [previewArgs('missing'), previewArgs(f.other, null),
    previewArgs(f.a, f.inactive.id), previewArgs(f.a, f.foreignProject.id), previewArgs(f.a, 'missing')]) {
    await expect(preview(args)).rejects.toMatchObject(unavailable)
    if (args.transactionId !== f.other) await expect(changes.preview(f.foreign, args)).rejects.toMatchObject(unavailable)
  }
  // The other owner may clear their own row, but may not assign it to our project.
  await expect(changes.preview(f.foreign, previewArgs(f.other, f.rockbluff.id))).rejects.toMatchObject(unavailable)
  await db.transaction.update({ where: { id: f.c }, data: { workspaceId: f.foreignProject.id } })
  await expect(preview(previewArgs(f.c, f.rockbluff.id))).rejects.toMatchObject(unavailable)
  expect(await db.propertyChangeIntent.count({ where: { userId: f.userId } })).toBe(0)
})

it('rejects a voided invoice payment, a dismissed suggestion, and a void bill', async () => {
  const invoice = await db.invoice.create({ data: { invoiceNumber: `test-${f.token}`, dueDate: date } })
  await db.invoicePayment.create({ data: { invoiceId: invoice.id, transactionId: f.a, amount: '20.00', paidDate: date, voidedAt: date } })
  await db.invoicePaymentSuggestion.create({ data: { invoiceId: invoice.id, userId: f.foreign, transactionId: f.b, confidence: 'high', reasoning: 'test', status: 'DISMISSED' } })
  const vendor = await db.vendor.create({ data: { userId: f.userId, name: 'Vendor' } })
  const workOrder = await db.workOrder.create({ data: { userId: f.userId, workspaceId: f.rockbluff.id, vendorId: vendor.id, title: 'Work order' } })
  await db.bill.create({ data: { userId: f.userId, workOrderId: workOrder.id, workspaceId: f.rockbluff.id, vendorId: vendor.id, amount: '20.00', issueDate: date, transactionId: f.c, status: 'VOID' } })
  for (const id of [f.a, f.b, f.c]) await expect(preview(previewArgs(id, f.rockbluff.id))).rejects.toMatchObject({ status: 404 })
})

it('blocks a link committed after staging and permits discard of the stale intent', async () => {
  const intentId = await pending()
  const before = await ledger()
  const invoice = await db.invoice.create({ data: { invoiceNumber: `test-${f.token}`, dueDate: date } })
  await db.invoicePayment.create({ data: { invoiceId: invoice.id, transactionId: f.a, amount: '20.00', paidDate: date } })
  expect(await changes.review(f.userId, intentId)).toMatchObject({ isStale: true })
  await expect(changes.applyWithApproval(f.userId, intentId, { channel: 'browser' })).rejects.toMatchObject({ status: 409 })
  expect(await audit(intentId)).toMatchObject({ state: 'PENDING' })
  expect(await ledger()).toEqual(before)
  const discarded = await changes.resolveBrowser(f.userId, intentId, (await audit(intentId)).reviewVersion, 'discard')
  expect(discarded).toMatchObject({ status: 'discarded' })
  expect(await ledger()).toEqual(before)
})

it.each([
  ['amount', { amount: '80.00' }], ['date', { date: new Date('2026-11-03T12:00:00.000Z') }],
  ['full description', { description: 'Sensitive full description revised' }],
] as const)('blocks an ordinary writer changing %s (even with the same updatedAt)', async (_field, data) => {
  const intentId = await pending()
  const { updatedAt } = (await ledger()).find(row => row.id === f.a)!
  await db.transaction.update({ where: { id: f.a }, data: { ...data, updatedAt } })
  const current = await ledger()
  expect(await changes.review(f.userId, intentId)).toMatchObject({ isStale: true })
  await expect(changes.applyWithApproval(f.userId, intentId, { channel: 'browser' })).rejects.toMatchObject({ status: 409 })
  expect(await ledger()).toEqual(current)
  expect(await audit(intentId)).toMatchObject({ state: 'PENDING' })
})

it.each(['project rename', 'archive', 'account currency'] as const)('invalidates the review on %s', async operation => {
  const intentId = await pending()
  if (operation === 'project rename') await db.workspace.update({ where: { id: f.rockbluff.id }, data: { name: 'New name' } })
  if (operation === 'archive') await db.workspace.update({ where: { id: f.rockbluff.id }, data: { isActive: false } })
  if (operation === 'account currency') await db.account.update({ where: { id: f.eur.id }, data: { currency: 'GBP' } })
  expect(await changes.review(f.userId, intentId)).toMatchObject({ isStale: true })
  await expect(changes.applyWithApproval(f.userId, intentId, { channel: 'browser' })).rejects.toMatchObject({ status: 409 })
  expect(await audit(intentId)).toMatchObject({ state: 'PENDING' })
})

it('binds ownership, rejects forged IDs, expiry and opposite terminal actions', async () => {
  const intentId = await pending()
  const stored = await audit(intentId)
  const unknown = { status: 404, message: 'Record not found.' }
  await expect(changes.review(f.foreign, intentId)).rejects.toMatchObject(unknown)
  await expect(changes.applyWithApproval(f.foreign, intentId, { channel: 'browser' })).rejects.toMatchObject(unknown)
  await expect(changes.review(f.userId, '12345678-abcd-4333-8444-1234567890ab')).rejects.toMatchObject(unknown)
  await expect(changes.resolveBrowser(f.userId, intentId, 'a'.repeat(64), 'apply')).rejects.toMatchObject({ status: 409 })

  const applied = await changes.resolveBrowser(f.userId, intentId, stored.reviewVersion, 'apply')
  expect(applied).toMatchObject({ status: 'applied' })
  await expect(changes.resolveBrowser(f.userId, intentId, stored.reviewVersion, 'discard')).rejects.toMatchObject({ status: 409 })
  expect((await ledger()).find(row => row.id === f.a)?.workspaceId).toBe(f.rockbluff.id)

  const second = await pending(previewArgs(f.b, null))
  now += LIFETIME_MS
  await expect(changes.applyWithApproval(f.userId, second, { channel: 'browser' })).rejects.toMatchObject({ status: 410 })
  await expect(changes.resolveBrowser(f.userId, second, (await audit(second)).reviewVersion, 'discard')).rejects.toMatchObject({ status: 410 })
})

it('enforces the shared 24-hour quota', async () => {
  for (let index = 0; index < QUOTA; index++) await preview()
  await expect(preview()).rejects.toMatchObject({ status: 409, message: expect.stringContaining('Too many') })
  now = base + QUOTA_WINDOW_MS
  expect(await preview()).toMatchObject({ intentId: expect.any(String) })
})

it('arbitrates concurrent same-intent applies with one write and identical receipts', async () => {
  const intentId = await pending()
  const [first, second] = await Promise.allSettled([
    changes.applyWithApproval(f.userId, intentId, { channel: 'browser' }),
    changes.applyWithApproval(f.userId, intentId, { channel: 'browser' }),
  ])
  expect(first.status).toBe('fulfilled')
  expect(second.status).toBe('fulfilled')
  expect(first).toMatchObject({ value: expect.objectContaining({ status: 'applied', receiptId: intentId }) })
  expect(second).toMatchObject({ value: expect.objectContaining({ status: 'applied', receiptId: intentId }) })
  expect(await db.propertyChangeIntent.count({ where: { userId: f.userId, state: 'APPLIED' } })).toBe(1)
})

it('serializes conflicting previews so only one applies', async () => {
  const first = await pending(previewArgs(f.a, f.rockbluff.id))
  const second = await pending(previewArgs(f.a, null))
  const results = await Promise.allSettled([
    changes.applyWithApproval(f.userId, first, { channel: 'browser' }),
    changes.applyWithApproval(f.userId, second, { channel: 'browser' }),
  ])
  const applied = results.find(result => result.status === 'fulfilled')
  expect(applied?.value).toMatchObject({ status: 'applied' })
  expect(results).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ status: 409 }) })
  expect(await db.propertyChangeIntent.count({ where: { userId: f.userId, state: 'APPLIED' } })).toBe(1)
})

it('gives up on P2034 after three fresh attempts, without changing ledger or audit', async () => {
  const intentId = await pending()
  const snapshot = await ledger()
  const reject = vi.fn(() => { throw Object.assign(new Error('fixture conflict'), { code: 'P2034' }) })
  const conflict = createPropertyChanges({ propertyChangeIntent: db.propertyChangeIntent as never, ledgerChangeSet: db.ledgerChangeSet as never, transaction: db.transaction as never, workspace: db.workspace as never, taxClose: db.taxClose as never, allocationSet: db.allocationSet as never, $transaction: reject as never }, clock)
  await expect(conflict.applyWithApproval(f.userId, intentId, { channel: 'browser' })).rejects.toMatchObject({ status: 503 })
  expect(reject).toHaveBeenCalledTimes(3)
  expect(await ledger()).toEqual(snapshot)
  expect(await audit(intentId)).toMatchObject({ state: 'PENDING' })
})

it('supports a set then correct-back round trip', async () => {
  const forward = await pending(previewArgs(f.a, f.rockbluff.id))
  await changes.applyWithApproval(f.userId, forward, { channel: 'mcp_elicitation' })
  const back = await preview(previewArgs(f.a, f.business.id))
  expect(back.before).toEqual({ projectId: f.rockbluff.id, projectName: 'Rockbluff' })
  const receipt = await changes.applyWithApproval(f.userId, back.intentId, { channel: 'mcp_elicitation' })
  expect(receipt.after).toEqual({ projectId: f.business.id, projectName: 'Business' })
  expect((await ledger()).find(row => row.id === f.a)?.workspaceId).toBe(f.business.id)
})
