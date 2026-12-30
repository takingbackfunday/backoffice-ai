/**
 * Financial statements service — Postgres-backed suite.
 *
 * Only included by `vitest.financial-statements-postgres.config.ts`, which
 * validates an explicit loopback URL with a `_test` database. Never point this
 * at a shared branch: the suite creates and deletes real rows.
 *
 * Covers service gates 11 (hash/freeze), 12 (issue refusals), 13 (isolation)
 * and 14 (currency) plus loader read-through of entered statement periods.
 */

import { randomUUID } from 'node:crypto'
import { PrismaPg } from '@prisma/adapter-pg'
import * as XLSX from 'xlsx'
import { afterAll, beforeEach, expect, it } from 'vitest'
import { PrismaClient } from '@/generated/prisma/client'
import { FinancialStatementsError, createFinancialStatementsService } from './service'
import { buildStatementsWorkbook } from './render-xlsx'
import { generateStatementsPdf } from './render-pdf'
import { hashCanonical } from '@/lib/tax-close/snapshot'
import { projectExpenses } from '@/components/financial-statements/project-expenses'
import type { StatementsPreview } from './types'

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.FINANCIAL_STATEMENTS_TEST_DATABASE_URL! }) })
const service = createFinancialStatementsService(db)

const day = (value: string) => new Date(`${value}T00:00:00.000Z`)

async function seed() {
  const token = randomUUID()
  const userId = `owner-${token}`
  const foreign = `other-${token}`
  const institution = await db.institutionSchema.create({ data: { name: `Test bank ${token}`, country: 'US', csvMapping: {} } })
  const account = (owner: string, name: string) => db.account.create({
    data: { userId: owner, institutionSchemaId: institution.id, name, type: 'CHECKING', currency: 'USD' },
  })
  const [checking, savings, foreignAccount] = await Promise.all([
    account(userId, 'Business Checking'), account(userId, 'Savings'), account(foreign, 'Foreign Checking'),
  ])
  const settings = await db.account.create({
    data: { userId, institutionSchemaId: institution.id, name: 'EUR account', type: 'CHECKING', currency: 'EUR' },
  })
  const property = await db.project.create({ data: { userId, name: 'Duplex', slug: `duplex-${token}`, type: 'PROPERTY' } })
  const incomeGroup = await db.categoryGroup.create({ data: { userId, name: 'Rental income', sortOrder: 0, taxType: 'income', scheduleRef: 'E' } })
  const rentCategory = await db.category.create({ data: { userId, groupId: incomeGroup.id, name: 'Rents received', sortOrder: 0 } })
  const transferGroup = await db.categoryGroup.create({ data: { userId, name: 'Transfers & non-deductible', sortOrder: 1, taxType: 'non_deductible', scheduleRef: 'none' } })
  const transferCategory = await db.category.create({ data: { userId, groupId: transferGroup.id, name: 'Account transfer', sortOrder: 0, statementRole: 'TRANSFER' } })
  const transaction = (id: string, accountId: string, date: string, amount: string, categoryId: string | null, projectId: string | null) => ({
    id: `${token}-${id}`, accountId, projectId, date: day(date), amount, description: `Row ${id}`, categoryId, duplicateHash: `dup-${token}-${id}`, rawData: {},
  })
  await db.transaction.createMany({ data: [
    transaction('rent', checking.id, '2026-01-15', '1000.00', rentCategory.id, property.id),
  ] })
  const rentId = `${token}-rent`
  await db.accountBalanceAnchor.createMany({ data: [
    { userId, accountId: checking.id, date: day('2025-12-31'), balance: '0.00', source: 'STATEMENT', evidence: 'Dec 2025 statement', createdByUserId: userId },
    { userId, accountId: checking.id, date: day('2026-01-31'), balance: '1000.00', source: 'STATEMENT', evidence: 'Jan 2026 statement', createdByUserId: userId },
  ] })
  await db.balanceItem.create({
    data: { userId, projectId: property.id, kind: 'FIXED_ASSET_COST', label: 'Purchase price', date: day('2024-06-01'), amount: '5000.00', evidence: 'Closing statement' },
  })
  const set = await service.createSet(userId, {
    entityName: 'GMAS Properties', fiscalYear: 2026, asOfDate: '2026-01-31',
    accountIds: [checking.id], personalWorkspaceIds: [], comparatives: [], includeDepreciation: false,
  })
  return {
    token, userId, foreign, checking, savings, foreignAccount, settings, property,
    rentCategory, transferCategory, transferGroup, set, rentId,
    addTransfer: async () => db.transaction.create({
      data: transaction('transfer', checking.id, '2026-01-20', '-300.00', transferCategory.id, null),
    }),
  }
}

let f: Awaited<ReturnType<typeof seed>>
beforeEach(async () => { f = await seed() })
afterAll(() => db.$disconnect())

// ── Set scope and validation ─────────────────────────────────────────────────

it('creates and lists sets with scope, currency and latest revision', async () => {
  const sets = await service.listSets(f.userId)
  expect(sets).toHaveLength(1)
  expect(sets[0]).toMatchObject({
    entityName: 'GMAS Properties', fiscalYear: 2026, asOfDate: '2026-01-31', currency: 'USD',
    accountIds: [f.checking.id], status: 'DRAFT', latestRevision: null,
  })
})

it('rejects foreign accounts with 404, mixed currency and bad as-of dates with 400', async () => {
  await expect(service.createSet(f.userId, {
    entityName: 'X', fiscalYear: 2026, asOfDate: '2026-01-31', accountIds: [f.foreignAccount.id],
  })).rejects.toMatchObject({ status: 404 })
  await expect(service.createSet(f.userId, {
    entityName: 'X', fiscalYear: 2026, asOfDate: '2026-01-31', accountIds: [f.checking.id, f.settings.id],
  })).rejects.toMatchObject({ status: 400, code: 'MULTI_CURRENCY' })
  await expect(service.createSet(f.userId, {
    entityName: 'X', fiscalYear: 2026, asOfDate: '2026-01-15', accountIds: [f.checking.id],
  })).rejects.toMatchObject({ status: 400 })
  await expect(service.createSet(f.userId, {
    entityName: '', fiscalYear: 2026, asOfDate: '2026-01-31', accountIds: [f.checking.id],
  })).rejects.toThrow(FinancialStatementsError)
})

// ── Preview and the equity tie ───────────────────────────────────────────────

it('previews a ready set with Δ = 0 and an exact roll-forward', async () => {
  const result = await service.previewStatements(f.userId, f.set.id)
  expect(result.preview.readiness.ready).toBe(true)
  expect(result.preview.balanceSheet.unreconciledDifferenceCents).toBe(0)
  expect(result.preview.incomeStatement.netIncomeCents).toBe(100_000)
  expect(result.preview.balanceSheet.cashCents).toBe(100_000)
  expect(result.preview.balanceSheet.fixedAssetsNetCents).toBe(500_000)
  expect(result.preview.classified[0]).toMatchObject({ bucket: 'REVENUE', rule: 5, categoryId: f.rentCategory.id })
})

it('reads entered statement periods through as anchors with no copying', async () => {
  const close = await db.taxClose.create({ data: { userId: f.userId, taxYear: 2026, accountIds: [f.savings.id], status: 'DRAFT' } })
  await db.statementPeriod.create({
    data: {
      userId: f.userId, closeId: close.id, accountId: f.savings.id, period: '2026-01', currency: 'USD',
      openingBalance: '50.00', closingBalance: '150.00', statementActivity: '100.00', status: 'RECONCILED',
      sourceEvidence: 'Jan 2026 statement, p.1',
    },
  })
  await db.transaction.create({ data: {
    id: `savings-row-${f.token}`, accountId: f.savings.id, date: day('2026-01-15'), amount: '100.00',
    description: 'Rent into savings', categoryId: f.rentCategory.id, duplicateHash: `dup-${f.token}-savings`, rawData: {},
  } })
  const set = await service.createSet(f.userId, {
    entityName: 'GMAS Properties', fiscalYear: 2026, asOfDate: '2026-01-31',
    accountIds: [f.savings.id], personalWorkspaceIds: [], comparatives: [], includeDepreciation: false,
  })
  const result = await service.previewStatements(f.userId, set.id)
  expect(result.preview.readiness.ready).toBe(true)
  expect(result.preview.balanceSheet.cashCents).toBe(15_000)
  expect(result.preview.balanceSheet.unreconciledDifferenceCents).toBe(0)
  expect(result.preview.balanceSheet.accounts[0].provenance.anchorDate).toBe('2026-01-31')
})

it('blocks a broken roll-forward with the exact difference', async () => {
  await db.accountBalanceAnchor.update({
    where: { accountId_date: { accountId: f.checking.id, date: day('2026-01-31') } },
    data: { balance: '900.00' },
  })
  const result = await service.previewStatements(f.userId, f.set.id)
  const blocker = result.preview.readiness.steps.books.blockers.find(entry => entry.code === 'ROLLFORWARD_BREAK')
  expect(blocker?.amountCents).toBe(10_000)
  expect(result.preview.readiness.ready).toBe(false)
  expect(result.preview.balanceSheet.unreconciledDifferenceCents).toBe(-10_000)
})

// ── Freeze (gate 11 groundwork) ──────────────────────────────────────────────

it('freezes reproducible drafts: same inputs, same hash, new revision', async () => {
  const first = await service.freezeStatements(f.userId, f.set.id, { createdByUserId: f.userId })
  expect(first).toMatchObject({ revision: 1, isDraft: true })
  expect(first.downloadPath).toContain(first.id)
  const second = await service.freezeStatements(f.userId, f.set.id, { createdByUserId: f.userId })
  expect(second.revision).toBe(2)
  expect(second.contentHash).toBe(first.contentHash)
  const snapshots = await service.listSnapshots(f.userId, f.set.id)
  expect(snapshots.map(snapshot => snapshot.revision)).toEqual([2, 1])
  await expect(service.freezeStatements(f.userId, f.set.id, { isDraft: false })).rejects.toMatchObject({ status: 409 })
})

it('pins expense evidence to the reviewed revision and rejects a changed Payee at issue', async () => {
  const { userId, checking, set, property } = f
  const group = await db.categoryGroup.create({ data: { userId, name: 'Repairs', sortOrder: 2, taxType: 'expense', scheduleRef: 'E' } })
  const category = await db.category.create({ data: { userId, groupId: group.id, name: 'Plumbing', sortOrder: 0 } })
  const payee = await db.payee.create({ data: { userId, name: 'Local plumber' } })
  const entry = await db.transaction.create({ data: {
    accountId: checking.id, projectId: property.id, categoryId: category.id, payeeId: payee.id,
    date: day('2026-01-23'), amount: '-72.45', description: 'CARD PLUMBING', rawData: {}, duplicateHash: randomUUID(),
  } })
  await db.accountBalanceAnchor.update({ where: { accountId_date: { accountId: checking.id, date: day('2026-01-31') } },
    data: { balance: '927.55' } })
  const receipt = await db.receipt.create({ data: { userId, transactionId: entry.id,
    originalHash: randomUUID(), originalSizeKb: 1, mimeType: 'image/png', originalFileKey: 'private-file-key' } })
  const live = await service.previewStatements(userId, set.id)
  const review = await service.issuePreview(userId, set.id)
  expect(review.ready).toBe(true)
  const frozen = await service.freezeStatements(userId, set.id)
  expect(review.previewHash).toBe(frozen.contentHash)
  await db.payee.update({ where: { id: payee.id }, data: { name: 'Renamed Payee' } })
  await expect(service.issueStatements(userId, set.id, review.previewHash!, { name: 'Owner', title: 'Director' }))
    .rejects.toMatchObject({ status: 409, message: expect.stringContaining('changed after preview') })
  await db.receipt.update({ where: { id: receipt.id }, data: { transactionId: null } })
  await expect(service.getSnapshot(f.foreign, frozen.id)).rejects.toMatchObject({ status: 404 })
  const saved = await service.getSnapshot(userId, frozen.id)
  expect(hashCanonical(saved.payload)).toBe(frozen.contentHash)
  const details = projectExpenses(saved.payload as unknown as StatementsPreview, 'Draft revision 1')
  expect(details.categories).toEqual(projectExpenses(live.preview, 'Live').categories)
  expect(details.categories).toMatchObject([{ categoryId: category.id, amountCents: -7245, lines: [{
    payee: 'Local plumber', description: 'CARD PLUMBING', bankAmountCents: -7245, contributionCents: -7245,
    links: [{ href: `/transactions/${entry.id}` }, { href: `/receipts?transactionId=${entry.id}&receiptId=${receipt.id}` }],
  }] }])
  expect(JSON.stringify(saved.payload)).not.toContain('private-file-key')
  expect(projectExpenses((await service.previewStatements(userId, set.id)).preview, 'Live').categories[0].lines[0])
    .toMatchObject({ payee: 'Renamed Payee', links: [{ href: `/transactions/${entry.id}` }] })
})

it('changes the hash when the ledger changes', async () => {
  const first = await service.freezeStatements(f.userId, f.set.id)
  await db.transaction.update({ where: { id: f.rentId }, data: { amount: '1100.00', description: 'Corrected rent' } })
  const second = await service.freezeStatements(f.userId, f.set.id)
  expect(second.contentHash).not.toBe(first.contentHash)
})

it('re-downloading a stored snapshot after ledger edits is byte-identical (gate 11)', async () => {
  const frozen = await service.freezeStatements(f.userId, f.set.id)
  const stored = await db.financialStatementSnapshot.findUniqueOrThrow({ where: { id: frozen.id } })
  const row = {
    id: stored.id, revision: stored.revision, contentHash: stored.contentHash, isDraft: stored.isDraft,
    createdAt: stored.createdAt, attestation: stored.attestation, payload: stored.payload,
  }
  const before = buildStatementsWorkbook(row)
  await db.transaction.update({ where: { id: f.rentId }, data: { amount: '1200.00', description: 'Later edit' } })
  const after = buildStatementsWorkbook(await db.financialStatementSnapshot.findUniqueOrThrow({ where: { id: frozen.id } }))
  expect(before.equals(after)).toBe(true)
  expect((await generateStatementsPdf(row)).subarray(0, 5).toString()).toBe('%PDF-')
})

it('renders a stored legacy 2026.1 payload byte-identically and ignores 2026.2-only fields (gate 4)', async () => {
  const frozen = await service.freezeStatements(f.userId, f.set.id, { createdByUserId: f.userId })
  const stored = await db.financialStatementSnapshot.findUniqueOrThrow({ where: { id: frozen.id } })
  const payload = stored.payload as Record<string, unknown>
  const legacy = JSON.parse(JSON.stringify({ ...payload, version: '2026.1', comparatives: undefined, varianceNotes: undefined }))
  await db.financialStatementSnapshot.create({ data: {
    setId: f.set.id, userId: f.userId, revision: stored.revision + 1, contentHash: 'legacy-2026.1',
    isDraft: true, createdByUserId: f.userId, payload: legacy,
  } })
  const legacyRow = await db.financialStatementSnapshot.findUniqueOrThrow({
    where: { setId_revision: { setId: f.set.id, revision: stored.revision + 1 } },
  })
  const bytes = buildStatementsWorkbook(legacyRow)
  await db.transaction.update({ where: { id: f.rentId }, data: { amount: '1250.00' } })
  const reread = await db.financialStatementSnapshot.findUniqueOrThrow({ where: { id: legacyRow.id } })
  expect(buildStatementsWorkbook(reread).equals(bytes)).toBe(true)
  expect(XLSX.read(bytes, { type: 'buffer' }).SheetNames).toContain('Income Statement')
  expect(XLSX.read(bytes, { type: 'buffer' }).SheetNames).not.toContain('Comparative P&L')
})

// ── Issue (gate 12 groundwork) ───────────────────────────────────────────────

it('issues app-side when the preview hash matches, idempotently', async () => {
  const review = await service.issuePreview(f.userId, f.set.id)
  expect(review.ready).toBe(true)
  expect(review.previewHash).toMatch(/^[0-9a-f]{64}$/)
  await expect(service.issueStatements(f.userId, f.set.id, 'a'.repeat(64), { name: 'Samuel', title: 'Owner' }))
    .rejects.toMatchObject({ status: 409 })
  const issued = await service.issueStatements(f.userId, f.set.id, review.previewHash!, { name: 'Samuel', title: 'Owner' })
  expect(issued).toMatchObject({ isDraft: false, revision: 1 })
  expect(issued.attestation).toMatchObject({ name: 'Samuel', title: 'Owner' })
  const again = await service.issueStatements(f.userId, f.set.id, review.previewHash!, { name: 'Samuel', title: 'Owner' })
  expect(again.id).toBe(issued.id)
  expect((await service.getSet(f.userId, f.set.id)).status).toBe('ISSUED')
  expect(await service.listSnapshots(f.userId, f.set.id)).toHaveLength(1)
})

it('refuses to issue while a blocker is open and clears with waivers', async () => {
  await f.addTransfer()
  await db.accountBalanceAnchor.update({
    where: { accountId_date: { accountId: f.checking.id, date: day('2026-01-31') } },
    data: { balance: '700.00' },
  })
  const blocked = await service.issuePreview(f.userId, f.set.id)
  expect(blocked.ready).toBe(false)
  expect(blocked.previewHash).toBeNull()
  expect(blocked.blockers.some(blocker => blocker.code === 'TRANSFER_RESIDUAL')).toBe(true)
  await expect(service.issueStatements(f.userId, f.set.id, 'a'.repeat(64), { name: 'Samuel', title: 'Owner' }))
    .rejects.toMatchObject({ status: 409 })
  await service.setWaivers(f.userId, f.set.id, [
    {
      code: 'TRANSFER_RESIDUAL', subjectKey: 'transfers', explanation: 'Money moved to a personal account; documented in note 4.',
      byUserId: f.userId, at: new Date().toISOString(),
    },
    {
      code: 'EQUITY_DIFFERENCE', subjectKey: 'equity', explanation: 'Fully explained by the out-of-scope transfer above.',
      byUserId: f.userId, at: new Date().toISOString(),
    },
  ])
  const review = await service.issuePreview(f.userId, f.set.id)
  expect(review.ready).toBe(true)
  const issued = await service.issueStatements(f.userId, f.set.id, review.previewHash!, { name: 'Samuel', title: 'Owner' })
  expect(issued.isDraft).toBe(false)
})

it('refuses edits after issue: the set stays ISSUED and the issued snapshot stays', async () => {
  const review = await service.issuePreview(f.userId, f.set.id)
  await service.issueStatements(f.userId, f.set.id, review.previewHash!, { name: 'Samuel', title: 'Owner' })
  await expect(service.updateSet(f.userId, f.set.id, { includeDepreciation: true }))
    .rejects.toMatchObject({ status: 409, message: expect.stringContaining('immutable') })
  const issued = await service.getSet(f.userId, f.set.id)
  expect(issued.status).toBe('ISSUED')
  expect(issued.includeDepreciation).toBe(false)
  expect((await service.listSnapshots(f.userId, f.set.id))[0].isDraft).toBe(false)

  // Variance notes are edits too: an issued set must not be demoted by saving them.
  await expect(service.saveVarianceNotes(f.userId, f.set.id, {
    expectedUpdatedAt: issued.updatedAt,
    notes: [{ lineKey: 'revenue', column: 'CURRENT', text: 'Explained.' }],
  })).rejects.toMatchObject({ status: 409, message: expect.stringContaining('immutable') })
  expect((await service.getSet(f.userId, f.set.id)).status).toBe('ISSUED')
  expect((await service.previewStatements(f.userId, f.set.id)).varianceNotes).toEqual([])

  // Waivers are edits too: an issued set must not be demoted by setting them.
  await expect(service.setWaivers(f.userId, f.set.id, [{
    code: 'TRANSFER_RESIDUAL', subjectKey: 'transfers',
    explanation: 'Money moved to a personal account; documented in note 4.',
    byUserId: f.userId, at: new Date().toISOString(),
  }])).rejects.toMatchObject({ status: 409, message: expect.stringContaining('immutable') })
  const afterWaivers = await service.getSet(f.userId, f.set.id)
  expect(afterWaivers.status).toBe('ISSUED')
  expect(afterWaivers.waivers).toEqual([])
})

// ── Isolation (gate 13 groundwork) ───────────────────────────────────────────

it('never leaks another owner’s set, anchors, debts or items', async () => {
  await expect(service.previewStatements(f.foreign, f.set.id)).rejects.toMatchObject({ status: 404 })
  await expect(service.updateSet(f.foreign, f.set.id, { entityName: 'Stolen' })).rejects.toMatchObject({ status: 404 })
  await expect(service.deleteSet(f.foreign, f.set.id)).rejects.toMatchObject({ status: 404 })
  const anchor = await service.createAnchor(f.userId, {
    accountId: f.checking.id, date: '2026-02-28', balanceCents: 100_000, source: 'OWNER_DECLARED', evidence: null,
  })
  await expect(service.updateAnchor(f.foreign, anchor.id, { balanceCents: 1 })).rejects.toMatchObject({ status: 404 })
  await expect(service.deleteAnchor(f.foreign, anchor.id)).rejects.toMatchObject({ status: 404 })
  const debt = await service.createDebt(f.userId, { creditor: 'Bank', kind: 'TERM_LOAN' })
  await expect(service.updateDebt(f.foreign, debt.id, { creditor: 'X' })).rejects.toMatchObject({ status: 404 })
  const item = await service.createItem(f.userId, {
    kind: 'OTHER_ASSET', label: 'Prepaid', date: '2026-01-01', amountCents: 1_000, workspaceId: null,
  })
  await expect(service.updateItem(f.foreign, item.id, { label: 'X' })).rejects.toMatchObject({ status: 404 })
  expect(await service.listDebts(f.foreign)).toEqual([])
  expect(await service.listItems(f.foreign)).toEqual([])
  expect(await service.listAnchors(f.foreign)).toEqual([])
})

// ── Anchors, debts and items ─────────────────────────────────────────────────

it('creates, updates and deletes an anchor with owner scoping', async () => {
  const anchor = await service.createAnchor(f.userId, {
    accountId: f.checking.id, date: '2026-02-28', balanceCents: 100_000, source: 'STATEMENT', evidence: 'Feb 28 statement',
  })
  await expect(service.createAnchor(f.userId, {
    accountId: f.checking.id, date: '2026-02-28', balanceCents: 1, source: 'STATEMENT',
  })).rejects.toMatchObject({ status: 409 })
  await expect(service.createAnchor(f.userId, {
    accountId: f.checking.id, date: '2026-03-31', balanceCents: 1, source: 'STATEMENT', evidence: '123456789',
  })).rejects.toMatchObject({ status: 400 })
  await expect(service.createAnchor(f.userId, {
    accountId: f.foreignAccount.id, date: '2026-03-31', balanceCents: 1, source: 'STATEMENT',
  })).rejects.toMatchObject({ status: 404 })
  const updated = await service.updateAnchor(f.userId, anchor.id, { balanceCents: 150_000, evidence: 'Corrected per page 2' })
  expect(updated).toMatchObject({ balanceCents: 150_000, evidence: 'Corrected per page 2' })
  const anchors = await service.listAnchors(f.userId, [f.checking.id])
  expect(anchors.some(entry => entry.id === anchor.id)).toBe(true)
  await service.deleteAnchor(f.userId, anchor.id)
  expect((await service.listAnchors(f.userId, [f.checking.id])).some(entry => entry.id === anchor.id)).toBe(false)
})

it('debts take dated balances; kind OTHER is card metadata and takes none', async () => {
  const debt = await service.createDebt(f.userId, {
    creditor: 'Wells Fargo', kind: 'MORTGAGE', workspaceId: f.property.id, originalAmountCents: 5_000_000,
    originationDate: '2024-05-01', interestRatePct: 6.5, monthlyPaymentCents: 120_000, maturityDate: '2054-05-01',
    collateral: 'Duplex', status: 'CURRENT', toBeRefinanced: false,
  })
  const balance = await service.createDebtBalance(f.userId, debt.id, { date: '2026-01-31', balanceCents: 4_900_000, evidence: 'Jan statement' })
  await expect(service.createDebtBalance(f.userId, debt.id, { date: '2026-01-31', balanceCents: 4_800_000 }))
    .rejects.toMatchObject({ status: 409 })
  const card = await service.createDebt(f.userId, { creditor: 'Chase card', kind: 'OTHER' })
  await expect(service.createDebtBalance(f.userId, card.id, { date: '2026-01-31', balanceCents: 1 }))
    .rejects.toMatchObject({ status: 400 })
  await service.deleteDebtBalance(f.userId, debt.id, balance.id)
  await db.debtBalance.create({ data: { debtId: debt.id, date: day('2026-01-31'), balance: '49000.00' } })
  await service.deleteDebt(f.userId, debt.id)
  expect(await db.debtBalance.count({ where: { debtId: debt.id } })).toBe(0)
})

it('live serializers mask corrupt foreign project links; stored rows and snapshot inputs stay raw (B5)', async () => {
  const foreignProject = await db.project.create({
    data: { userId: f.foreign, name: 'Foreign synthetic', slug: `foreign-${f.token}`, type: 'PROPERTY' },
  })
  const frozen = await service.freezeStatements(f.userId, f.set.id)
  const storedBefore = await db.financialStatementSnapshot.findUniqueOrThrow({ where: { id: frozen.id } })

  const debt = await service.createDebt(f.userId, {
    creditor: 'Synthetic Bank', kind: 'MORTGAGE', workspaceId: f.property.id,
  })
  const item = await service.createItem(f.userId, {
    kind: 'OTHER_ASSET', label: 'Synthetic prepaid', date: '2026-01-01', amountCents: 1_000, workspaceId: f.property.id,
  })

  // Corrupt the live project links directly, bypassing service validation.
  await db.financialStatementSet.update({
    where: { id: f.set.id },
    data: { personalProjectIds: [foreignProject.id] },
  })
  await db.debt.update({ where: { id: debt.id }, data: { projectId: foreignProject.id } })
  await db.balanceItem.update({ where: { id: item.id }, data: { projectId: foreignProject.id } })

  // Live summaries filter personal projects only; account scope passes through raw.
  const listed = await service.getSet(f.userId, f.set.id)
  expect(listed.accountIds).toEqual([f.checking.id])
  expect(listed.personalWorkspaceIds).toEqual([])
  expect(JSON.stringify(listed.personalWorkspaceIds)).not.toContain(foreignProject.id)
  const sets = await service.listSets(f.userId)
  expect(sets.find(set => set.id === f.set.id)?.personalWorkspaceIds).toEqual([])

  const debts = await service.listDebts(f.userId)
  expect(debts.find(row => row.id === debt.id)?.workspaceId).toBeNull()
  expect(JSON.stringify(debts)).not.toContain(foreignProject.id)
  const items = await service.listItems(f.userId)
  expect(items.find(row => row.id === item.id)?.workspaceId).toBeNull()
  expect(JSON.stringify(items)).not.toContain(foreignProject.id)

  // Stored rows are never rewritten by a live read.
  expect((await db.financialStatementSet.findUniqueOrThrow({ where: { id: f.set.id } })).personalProjectIds)
    .toEqual([foreignProject.id])
  expect((await db.debt.findUniqueOrThrow({ where: { id: debt.id } })).projectId).toBe(foreignProject.id)

  // The earlier frozen snapshot is a historical record: masking never rewrites it.
  const snapshot = await service.getSnapshot(f.userId, frozen.id)
  expect(snapshot.contentHash).toBe(storedBefore.contentHash)
  expect(JSON.stringify(snapshot.payload)).toBe(JSON.stringify(storedBefore.payload))

  await expect(service.previewStatements(f.userId, f.set.id)).rejects.toMatchObject({ status: 409 })
  await expect(service.freezeStatements(f.userId, f.set.id)).rejects.toMatchObject({ status: 409 })
  await db.financialStatementSet.update({ where: { id: f.set.id }, data: { personalProjectIds: [] } })
  // Even with a valid scope, corrupt grouping inputs must not appear in a live preview.
  await expect(service.issuePreview(f.userId, f.set.id)).rejects.toMatchObject({ status: 409 })
  expect(await db.financialStatementSnapshot.count({ where: { setId: f.set.id } })).toBe(1)
})

it('keeps archived accounts in historical scope: create, update and anchor', async () => {
  await db.account.update({ where: { id: f.savings.id }, data: { archivedAt: new Date() } })
  const set = await service.createSet(f.userId, {
    entityName: 'Old entity', fiscalYear: 2026, asOfDate: '2026-01-31',
    accountIds: [f.savings.id], comparatives: [], includeDepreciation: false,
  })
  expect(set.accountIds).toEqual([f.savings.id])
  const updated = await service.updateSet(f.userId, set.id, { entityName: 'Old entity renamed' })
  expect(updated.accountIds).toEqual([f.savings.id])
  const anchor = await service.createAnchor(f.userId, {
    accountId: f.savings.id, date: '2026-01-31', balanceCents: 500, source: 'STATEMENT', evidence: 'paper statement',
  })
  expect(anchor.accountId).toBe(f.savings.id)
  await expect(service.createAnchor(f.userId, {
    accountId: f.foreignAccount.id, date: '2026-01-31', balanceCents: 1, source: 'STATEMENT',
  })).rejects.toMatchObject({ status: 404 })
})

it('freezes the same hash after the in-scope account is archived', async () => {
  const first = await service.freezeStatements(f.userId, f.set.id)
  await db.account.update({ where: { id: f.checking.id }, data: { archivedAt: new Date() } })
  const second = await service.freezeStatements(f.userId, f.set.id)
  expect(second.contentHash).toBe(first.contentHash)
})

it('carries signed partial-match remainders from the loader and rehashes on a matchedAmount edit (slice C)', async () => {
  const close = await db.taxClose.create({
    data: { userId: f.userId, taxYear: 2026, accountIds: [f.checking.id, f.savings.id], status: 'DRAFT' },
  })
  const outId = `${f.token}-partial-out`
  const inId = `${f.token}-partial-in`
  await db.transaction.createMany({ data: [
    {
      id: outId, accountId: f.checking.id, date: day('2026-01-20'), amount: '-110.00',
      description: 'Transfer to savings', categoryId: f.transferCategory.id, duplicateHash: `dup-${f.token}-partial-out`, rawData: {},
    },
    {
      id: inId, accountId: f.savings.id, date: day('2026-01-20'), amount: '100.00',
      description: 'Transfer from checking', categoryId: f.transferCategory.id, duplicateHash: `dup-${f.token}-partial-in`, rawData: {},
    },
  ] })
  const match = await db.movementMatch.create({
    data: {
      userId: f.userId, closeId: close.id, kind: 'TRANSFER',
      fromTransactionId: outId, toTransactionId: inId, matchedAmount: '100.00',
    },
  })
  const set = await service.createSet(f.userId, {
    entityName: 'GMAS Properties', fiscalYear: 2026, asOfDate: '2026-01-31',
    accountIds: [f.checking.id, f.savings.id], comparatives: [], includeDepreciation: false,
  })
  const first = await service.previewStatements(f.userId, set.id)
  expect(first.preview.classified.filter(line => line.transactionId === outId)).toMatchObject([
    { bucket: 'TRANSFER', rule: 2, amountCents: -10_000 },
    { bucket: 'UNCLASSIFIED', rule: 2, amountCents: -1_000, warnings: ['PARTIAL_MOVEMENT_REMAINDER'] },
  ])
  expect(first.preview.classified.filter(line => line.transactionId === inId)).toMatchObject([
    { bucket: 'TRANSFER', rule: 2, amountCents: 10_000 },
  ])
  const blocker = first.preview.readiness.steps.classify.blockers.find(entry => entry.code === 'UNCLASSIFIED')
  expect(blocker).toMatchObject({ amountCents: 1_000, lineCount: 1, waivable: false })

  const frozen = await service.freezeStatements(f.userId, set.id)
  const storedRow = await db.financialStatementSnapshot.findUniqueOrThrow({ where: { id: frozen.id } })
  const storedBytes = buildStatementsWorkbook({
    id: storedRow.id, revision: storedRow.revision, contentHash: storedRow.contentHash,
    isDraft: storedRow.isDraft, createdAt: storedRow.createdAt, attestation: storedRow.attestation, payload: storedRow.payload,
  })

  await db.movementMatch.update({ where: { id: match.id }, data: { matchedAmount: '90.00' } })
  const second = await service.previewStatements(f.userId, set.id)
  expect(second.preview.classified.filter(line => line.transactionId === outId)).toMatchObject([
    { bucket: 'TRANSFER', rule: 2, amountCents: -9_000 },
    { bucket: 'UNCLASSIFIED', rule: 2, amountCents: -2_000, warnings: ['PARTIAL_MOVEMENT_REMAINDER'] },
  ])
  const refrozen = await service.freezeStatements(f.userId, set.id)
  expect(refrozen.contentHash).not.toBe(frozen.contentHash)

  // The previously frozen snapshot still renders its stored payload verbatim.
  const reread = await db.financialStatementSnapshot.findUniqueOrThrow({ where: { id: frozen.id } })
  expect(buildStatementsWorkbook({
    id: reread.id, revision: reread.revision, contentHash: reread.contentHash,
    isDraft: reread.isDraft, createdAt: reread.createdAt, attestation: reread.attestation, payload: reread.payload,
  }).equals(storedBytes)).toBe(true)
})

it('deletes a set with snapshots only with force', async () => {
  await service.freezeStatements(f.userId, f.set.id)
  await expect(service.deleteSet(f.userId, f.set.id)).rejects.toMatchObject({ status: 409 })
  await service.deleteSet(f.userId, f.set.id, { force: true })
  await expect(service.getSet(f.userId, f.set.id)).rejects.toMatchObject({ status: 404 })
  expect(await db.financialStatementSnapshot.count({ where: { setId: f.set.id } })).toBe(0)
})

it('refuses to force-delete a set with an issued snapshot (erasure only)', async () => {
  const review = await service.issuePreview(f.userId, f.set.id)
  await service.issueStatements(f.userId, f.set.id, review.previewHash!, { name: 'Samuel', title: 'Owner' })
  await expect(service.deleteSet(f.userId, f.set.id, { force: true }))
    .rejects.toMatchObject({ status: 409, message: expect.stringContaining('cannot be force-deleted') })
  expect((await service.getSet(f.userId, f.set.id)).status).toBe('ISSUED')
  expect(await db.financialStatementSnapshot.count({ where: { setId: f.set.id } })).toBe(1)
})
