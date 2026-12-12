import { randomUUID } from 'node:crypto'
import { inflateSync } from 'node:zlib'
import { PrismaPg } from '@prisma/adapter-pg'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import { PrismaClient } from '@/generated/prisma/client'
import { statementRoleBatches } from '@/lib/financial-statements/role-batch'
import { depositService } from '@/lib/deposits/service'
import { changedInputs } from './drift'
import { lockedDateFromError, requireLockedImpactConfirmation, splitLockedRows } from './guard'
import { changePeriodLock } from './service'
import { createFinancialStatementsService, liveStatementInputFingerprints } from '@/lib/financial-statements/service'
import { generateStatementsPdf } from '@/lib/financial-statements/render-pdf'
import { buildStatementsWorkbook } from '@/lib/financial-statements/render-xlsx'
import { depositEvidenceResponse } from '@/lib/api-response'

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.ALLOCATION_BATCH_TEST_DATABASE_URL! }) })
const day = new Date('2025-12-31T23:55:00Z')
const nextDay = new Date('2026-01-01T00:00:00Z')

async function setup() {
  const userId = `phase1-${randomUUID()}`
  const institution = await db.institutionSchema.create({ data: { name: 'Fixture bank', country: 'US', csvMapping: {} } })
  const account = await db.account.create({ data: { userId, name: 'Fixture account', type: 'CHECKING', currency: 'USD', institutionSchemaId: institution.id } })
  const workspace = await db.workspace.create({ data: { userId, name: 'Fixture property', slug: 'fixture-property', type: 'PROPERTY' } })
  const group = await db.categoryGroup.create({ data: { userId, name: 'Expense', taxType: 'expense' } })
  const categories = await Promise.all(['Loan principal repayment', 'Credit card payment'].map(name => db.category.create({ data: { userId, name, groupId: group.id } })))
  const rowData = { accountId: account.id, amount: '-10.00', date: day, rawData: {}, description: 'Vehicle lease', categoryId: categories[0].id, workspaceId: workspace.id }
  const row = await db.transaction.create({ data: { ...rowData, duplicateHash: randomUUID() } })
  const open = await db.transaction.create({ data: { ...rowData, date: nextDay, duplicateHash: randomUUID(), categoryId: categories[1].id } })
  const close = await db.taxClose.create({ data: { userId, taxYear: 2025, accountIds: [account.id] } })
  const period = await db.statementPeriod.create({ data: { userId, closeId: close.id, accountId: account.id, period: '2025-12', currency: 'USD', openingBalance: '10.00', closingBalance: '0.00' } })
  const set = await db.financialStatementSet.create({ data: { userId, entityName: 'Fixture entity', currency: 'USD', accountIds: [account.id], fiscalYear: 2026,
    asOfDate: new Date('2026-01-31'), comparatives: ['PRIOR_FY'] } })
  return { userId, account, workspace, group, rowData, row, open, categories, close, period, set }
}

let f: Awaited<ReturnType<typeof setup>>
beforeEach(async () => {
  vi.stubEnv('PERIOD_LOCKS_ENABLED', '1')
  vi.stubEnv('FINANCIAL_STATEMENTS_ENABLED', '1')
  vi.stubEnv('DEPOSIT_LIFECYCLE_ENABLED', '1')
  vi.stubEnv('CLOSE_VELOCITY_ENABLED', '1')
  f = await setup()
})
afterEach(() => vi.unstubAllEnvs())
afterAll(() => db.$disconnect())

const setLock = () => db.$transaction(tx => changePeriodLock(tx, f.userId, { date: '2025-12-31', source: 'SETTINGS', reason: 'Fixture review', expectedThrough: null }))
async function mustLock(tryWrite: Promise<unknown>, lockedDay = '2025-12-31') {
  await expect(tryWrite.catch(error => { throw Error(lockedDateFromError(error) ?? String(error)) })).rejects.toThrow(lockedDay)
}

it('enforces dated writes and cascades after disabling the UI, but keeps notes and tags editable', async () => {
  const { userId, account, workspace, row, rowData, open, categories, close, period } = f
  const fixedAsset = await db.fixedAsset.create({ data: { userId, workspaceId: workspace.id, name: 'Fixture building',
    assetClass: 'RESIDENTIAL_RENTAL_BUILDING', method: 'SL', convention: 'MID_MONTH', recoveryMonths: 330,
    placedInServiceDate: day, costBasis: '275000.00', provenance: 'APP' } })
  const depreciationEntry = await db.depreciationEntry.create({ data: { userId, fixedAssetId: fixedAsset.id,
    month: '2025-12', amount: '1000.00', basis: 'RECOMMENDED' } })
  const mileageTrip = await db.mileageTrip.create({ data: { userId, workspaceId: workspace.id, date: day,
    origin: 'Depot', destination: 'Site', purpose: 'Inspection', miles: '10.00', vehicleLabel: 'Truck',
    recordedAs: 'CONTEMPORANEOUS', provenance: 'APP' } })
  expect(await setLock()).toEqual({ lockedThroughDate: '2025-12-31' })
  vi.stubEnv('PERIOD_LOCKS_ENABLED', undefined)
  await mustLock(db.transaction.create({ data: { ...rowData, duplicateHash: randomUUID() } }))
  await mustLock(db.transaction.update({ where: { id: row.id }, data: { date: nextDay } }))
  await mustLock(db.transaction.update({ where: { id: open.id }, data: { date: day } }))
  await mustLock(db.transaction.update({ where: { id: row.id }, data: { categoryId: null, notes: 'Not notes-only' } }))
  await mustLock(db.transaction.deleteMany({ where: { accountId: account.id } }))
  await mustLock(db.account.delete({ where: { id: account.id } }))
  await mustLock(db.category.delete({ where: { id: categories[0].id } }))
  await mustLock(db.workspace.delete({ where: { id: workspace.id } }))
  await mustLock(db.statementLine.create({ data: { userId, periodId: period.id, date: day, amount: '-10.00' } }))
  await mustLock(db.timingItem.create({ data: { userId, periodId: period.id, amount: '-10.00', reason: 'fixture' } }))
  await mustLock(db.taxClose.delete({ where: { id: close.id } }))
  await mustLock(db.allocationSet.create({ data: { userId, closeId: close.id, transactionId: row.id, currency: 'USD', sourceAmount: row.amount } }))
  await mustLock(db.movementMatch.create({ data: { userId, closeId: close.id, fromTransactionId: open.id, toTransactionId: row.id, kind: 'TRANSFER', matchedAmount: '10.00' } }))
  await mustLock(db.accountBalanceAnchor.create({ data: { userId, accountId: account.id, createdByUserId: userId, balance: '100.00', date: day, source: 'STATEMENT' } }))
  await mustLock(db.balanceItem.create({ data: { userId, date: day, amount: '1.00', kind: 'OTHER_ASSET', label: 'Fixture' } }))
  await mustLock(db.fixedAsset.create({ data: { userId, name: 'Locked', assetClass: 'LAND', method: 'NONE', convention: 'NONE',
    placedInServiceDate: day, costBasis: '1.00', provenance: 'APP' } }))
  await mustLock(db.fixedAsset.update({ where: { id: fixedAsset.id }, data: { costBasis: '1.00' } }))
  await mustLock(db.fixedAsset.delete({ where: { id: fixedAsset.id } }))
  await mustLock(db.depreciationEntry.create({ data: { userId, fixedAssetId: fixedAsset.id, month: '2025-11', amount: '1.00', basis: 'PREPARER' } }), '2025-11-30')
  await mustLock(db.depreciationEntry.update({ where: { id: depreciationEntry.id }, data: { amount: '2.00' } }))
  await mustLock(db.depreciationEntry.delete({ where: { id: depreciationEntry.id } }))
  await mustLock(db.mileageTrip.create({ data: { userId, date: day, origin: 'A', destination: 'B', purpose: 'P', miles: '1.00',
    vehicleLabel: 'Truck', recordedAs: 'CONTEMPORANEOUS', provenance: 'APP' } }))
  await mustLock(db.mileageTrip.update({ where: { id: mileageTrip.id }, data: { miles: '2.00' } }))
  await mustLock(db.mileageTrip.delete({ where: { id: mileageTrip.id } }))
  expect(await db.transaction.update({ where: { id: row.id }, data: { notes: 'Updated', tags: ['owner'] } })).toMatchObject({ notes: 'Updated', tags: ['owner'] })
  expect(await db.fixedAsset.update({ where: { id: fixedAsset.id }, data: { name: 'Renamed in lock', evidence: 'still here' } }))
    .toMatchObject({ name: 'Renamed in lock' })
  expect(await db.mileageTrip.update({ where: { id: mileageTrip.id }, data: { notes: 'Note in lock' } }))
    .toMatchObject({ notes: 'Note in lock' })
  expect(await db.transaction.update({ where: { id: open.id }, data: { description: 'Open date' } })).toMatchObject({ description: 'Open date' })
  expect(splitLockedRows([row, open], '2025-12-31', item => item.date)).toEqual({ unlocked: [open], lockedRows: { count: 1, firstDate: '2025-12-31', lastDate: '2025-12-31' } })
})

it('records attended lock history, reports global impact, and fingerprints meaningful drift rather than notes', async () => {
  await setLock()
  const live = () => db.$transaction(tx => liveStatementInputFingerprints(tx, f.userId, f.set.id))
  const before = await live()
  await db.transaction.update({ where: { id: f.row.id }, data: { notes: 'Do not count as drift', tags: ['test'] } })
  expect(changedInputs(before, await live())).toEqual([])
  await expect(db.$transaction(tx => requireLockedImpactConfirmation(tx, f.userId, { categoryId: f.categories[0].id })))
    .rejects.toMatchObject({ code: 'CONFIRM_LOCKED_IMPACT', count: 1 })
  await db.$transaction(async tx => {
    await requireLockedImpactConfirmation(tx, f.userId, { categoryId: f.categories[0].id }, 1)
    await tx.category.update({ where: { id: f.categories[0].id }, data: { statementRole: 'LOAN_PRINCIPAL' } })
  })
  expect(changedInputs(before, await live())).toEqual(['taxonomy'])
  await db.$transaction(tx => changePeriodLock(tx, f.userId, { date: null, reason: 'Owner reason', source: 'SETTINGS', unlock: true, expectedThrough: '2025-12-31' }))
  const history = await db.periodLockEvent.findMany({ where: { userId: f.userId }, orderBy: { createdAt: 'asc' } })
  expect(history.map(item => [item.action, item.reason])).toEqual([['LOCK', 'Fixture review'], ['UNLOCK', 'Owner reason']])
})

it('refuses a dated write whose Repeatable Read snapshot predates the first lock', async () => {
  let snapshotReady!: () => void
  let proceed!: () => void
  const ready = new Promise<void>(resolve => { snapshotReady = resolve })
  const changed = new Promise<void>(resolve => { proceed = resolve })
  const writer = db.$transaction(async tx => {
    await tx.transaction.findUniqueOrThrow({ where: { id: f.row.id } })
    snapshotReady()
    await changed
    await tx.transaction.update({ where: { id: f.row.id }, data: { description: 'Must not apply' } })
  }, { isolationLevel: 'RepeatableRead' })
  try { await ready; await setLock() } finally { proceed() }
  await expect(writer).rejects.toMatchObject({ code: 'P2034' })
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.row.id } })).description).toBe('Vehicle lease')
})

it('rejects an entire statement-role batch when a category version changed', async () => {
  const service = statementRoleBatches(db)
  const date = new Date('2025-12-31')
  const set = await db.financialStatementSet.update({ where: { id: f.set.id }, data: { fiscalYear: 2025, asOfDate: date } })
  await db.transaction.update({ where: { id: f.open.id }, data: { date } })
  const review = await service.preview(f.userId, { setId: set.id })
  expect(review.suggestions).toEqual(expect.arrayContaining([expect.objectContaining({ suggestedRole: 'LOAN_PRINCIPAL', leaseRowCount: 1, projectedDebtDifference: '-10.00' })]))
  const changes = review.suggestions.map(item => ({ categoryId: item.categoryId, statementRole: item.suggestedRole, expectedUpdatedAt: item.expectedUpdatedAt }))
  await db.category.update({ where: { id: f.categories[1].id }, data: { updatedAt: new Date('2025-01-02') } })
  await expect(service.apply(f.userId, changes)).rejects.toMatchObject({ status: 409 })
  expect(await db.category.count({ where: { userId: f.userId, statementRole: { not: null } } })).toBe(0)
  expect((await service.apply(f.userId, (await service.preview(f.userId, { setId: set.id })).suggestions.map(item => ({ categoryId: item.categoryId,
    statementRole: item.suggestedRole, expectedUpdatedAt: item.expectedUpdatedAt })))).appliedCount).toBe(2)
})

it('uses the owned lease lifecycle, refuses a foreign owner, and protects a cash link', async () => {
  const service = depositService(db)
  const property = await db.propertyProfile.create({ data: { workspaceId: f.workspace.id, address: 'Fixture address' } })
  const unit = await db.unit.create({ data: { propertyProfileId: property.id, unitLabel: 'Fixture unit' } })
  const tenant = await db.tenant.create({ data: { userId: f.userId, name: 'Fixture tenant', email: `${f.userId}@example.invalid` } })
  const lease = await db.lease.create({ data: { unitId: unit.id, tenantId: tenant.id, status: 'ACTIVE', startDate: new Date('2025-01-01'),
    endDate: new Date('2025-12-31'), monthlyRent: '100.00', securityDeposit: '100.00' } })
  const cash = await db.transaction.create({ data: { ...f.rowData, duplicateHash: randomUUID(), amount: '100.00', description: 'Refundable security deposit' } })
  await expect(service.rollforward('foreign', { leaseId: lease.id, year: 2025 })).rejects.toMatchObject({ status: 404 })
  expect(await service.create(f.userId, { kind: 'HELD', date: '2025-12-31', amount: '100.00', transactionId: cash.id,
    leaseId: lease.id, confirmedRefundable: true })).toMatchObject({ warnings: ['ADVANCE_RENT_AS_DEPOSIT'] })
  expect(await service.rollforward(f.userId, { leaseId: lease.id, year: 2025 })).toMatchObject({ source: 'events', openingBalance: '0.00', closingBalance: '100.00' })
  await expect(db.transaction.delete({ where: { id: cash.id } }).catch(error => depositEvidenceResponse(error)?.status)).resolves.toBe(409)
  await setLock()
  await mustLock(service.create(f.userId, { kind: 'APPLIED_TO_RENT', date: '2025-12-31', amount: '10.00', leaseId: lease.id }))
})

it('compares fresh prior-year figures to the issued package and persists notes without editing that package', async () => {
  const { userId, account } = f
  const sets = createFinancialStatementsService(db)
  const prior = await db.financialStatementSet.create({ data: { userId, entityName: f.set.entityName, fiscalYear: 2025,
    asOfDate: new Date('2025-12-31'), accountIds: [account.id], currency: 'USD', status: 'ISSUED' } })
  const issued = await db.financialStatementSnapshot.create({ data: { userId, setId: prior.id, revision: 1,
    contentHash: 'fixture-prior', createdByUserId: userId, isDraft: false, payload: {
      version: '2026.1', incomeStatement: { netIncomeCents: -1500 }, scope: { accountIds: [account.id], personalWorkspaceIds: [], includeDepreciation: false },
    } } })
  const preview = await sets.previewStatements(userId, f.set.id)
  expect(preview.preview.comparatives?.issuedPrior).toEqual({ revision: 1, netIncomeCents: -1500, differenceCents: 500, scopeDiffers: false })
  const input = { expectedUpdatedAt: preview.set.updatedAt, notes: [{ lineKey: 'total:net-income', column: 'PRIOR_FY' as const, text: 'Different timing this year' }] }
  await expect(sets.saveVarianceNotes('foreign', f.set.id, input)).rejects.toMatchObject({ status: 404 })
  await expect(sets.saveVarianceNotes(userId, f.set.id, input)).resolves.toMatchObject({ savedCount: 1 })
  await expect(sets.saveVarianceNotes(userId, f.set.id, input)).rejects.toMatchObject({ status: 409 })
  const frozen = await sets.freezeStatements(userId, f.set.id)
  expect((await db.financialStatementSnapshot.findUniqueOrThrow({ where: { id: frozen.id } })).payload).toMatchObject({ version: '2026.2',
    varianceNotes: [expect.objectContaining(input.notes[0])], comparatives: { issuedPrior: { differenceCents: 500 } } })
  expect(await db.financialStatementSnapshot.findUniqueOrThrow({ where: { id: issued.id } })).toEqual(issued)
})

it('does not let a stale derived allocation override the current statements category when flags are off', async () => {
  vi.stubEnv('CLOSE_VELOCITY_ENABLED', undefined)
  const { userId, close, open, categories } = f
  await db.allocationSet.create({ data: { userId, closeId: close.id, transactionId: open.id, currency: 'USD', sourceAmount: open.amount,
    derivedCategoryId: categories[0].id, derivedWorkspaceId: open.workspaceId, lines: { create: { userId, amount: open.amount, treatment: 'EXCLUDED' } } } })
  const result = await createFinancialStatementsService(db).previewStatements(userId, f.set.id)
  expect(result.preview.classified.find(line => line.transactionId === open.id)).toMatchObject({ bucket: 'EXPENSE' })
  expect(result.notes.join()).toContain('allocation derived from a category/project that changed')
})

// The renderer uses built-in Helvetica and hex-encoded TJ operations. Decode
// page text rather than matching against compressed PDF bytes.
function pdfText(pdf: Buffer) {
  return [...pdf.toString('latin1').matchAll(/\bstream\r?\n(.*?)\r?\nendstream/gs)].flatMap(([, stream]) => {
    let body: string
    try { body = inflateSync(Buffer.from(stream, 'latin1')).toString('latin1') } catch { return [] }
    return [...body.matchAll(/\[(.*?)\]\s*TJ/gs)].map(([, chunks]) => [...chunks.matchAll(/<([\da-f]+)>/gi)]
      .map(([, hex]) => Buffer.from(hex, 'hex').toString('latin1')).join(''))
  }).join(' ').replace(/\s+/g, ' ')
}

it('discloses the independent deposit project scope in live statements and both issued exports', async () => {
  const { userId, account, workspace } = f
  const sets = createFinancialStatementsService(db)
  const reporting = await db.account.create({ data: { userId, name: 'Reporting bank', type: 'CHECKING', currency: 'USD', institutionSchemaId: account.institutionSchemaId } })
  const group = await db.categoryGroup.create({ data: { userId, name: 'Receipts', taxType: 'income' } })
  const category = await db.category.create({ data: { userId, name: 'Cash revenue', groupId: group.id } })
  const property = await db.propertyProfile.create({ data: { workspaceId: workspace.id, address: 'Fixture address' } })
  const unit = await db.unit.create({ data: { propertyProfileId: property.id, unitLabel: 'Fixture unit' } })
  const tenant = await db.tenant.create({ data: { userId, name: 'Fixture tenant', email: `${userId}@example.invalid` } })
  const leaseData = { unitId: unit.id, tenantId: tenant.id, status: 'ACTIVE' as const, startDate: new Date('2025-01-01'),
    endDate: new Date('2026-12-31'), monthlyRent: '900.00' }
  const lease = await db.lease.create({ data: { ...leaseData, currency: 'USD', securityDeposit: '500.00' } })
  await db.lease.create({ data: { ...leaseData, currency: 'EUR', securityDeposit: '900.00' } })
  const receipt = await db.transaction.create({ data: { ...f.rowData, amount: '500.00', description: 'Refundable security deposit', duplicateHash: randomUUID() } })
  const deposits = depositService(db)
  await deposits.create(userId, { kind: 'HELD', date: '2025-12-31', amount: '500.00', transactionId: receipt.id, leaseId: lease.id, confirmedRefundable: true })
  await deposits.create(userId, { kind: 'RETAINED_AS_INCOME', date: '2025-12-31', amount: '80.00', leaseId: lease.id })

  await db.transaction.createMany({ data: [
    ['2025-01-05', '50.00'], ['2025-02-05', '50.00'], ['2025-12-20', '30.00'], ['2026-01-05', '75.00'], ['2026-02-05', '75.00'],
  ].map(([date, amount]) => ({ accountId: reporting.id, categoryId: category.id, date: new Date(date), amount,
    description: 'Synthetic reporting receipt', rawData: {}, duplicateHash: randomUUID() })) })
  await db.accountBalanceAnchor.createMany({ data: [['2025-12-31', '130.00'], ['2026-02-28', '280.00']].map(([date, balance]) => ({
    userId, accountId: reporting.id, createdByUserId: userId, date: new Date(date), balance, source: 'STATEMENT', evidence: 'Fixture statement',
  })) })
  const set = await db.financialStatementSet.update({ where: { id: f.set.id }, data: {
    accountIds: [reporting.id], asOfDate: new Date('2026-02-28'), comparatives: ['PRIOR_YTD', 'PRIOR_FY'],
  } })

  const { preview } = await sets.previewStatements(userId, set.id)
  const fy = (priorFyCents: number) => expect.objectContaining({ key: 'total:net-income', currentCents: 15_000, priorYtdCents: 10_000, priorFyCents })
  expect(preview.comparatives?.lines).toContainEqual(fy(21_000))
  expect(preview.comparatives?.columns.map(c => [c.id, c.coverageStatus, c.coverageGaps.length])).toEqual([
    ['CURRENT', 'complete', 0], ['PRIOR_YTD', 'complete', 0], ['PRIOR_FY', 'partial', 9],
  ])
  expect(preview.grossActivityCents).toBe(15_000)
  expect(preview.balanceSheet).toMatchObject({ cashCents: 28_000, depositsHeldCents: 42_000, opening: { depositsHeldCents: 42_000 }, unreconciledDifferenceCents: 0 })
  expect(preview.scopeDisclosure.deposits).toContain('even if their cash moved through an unselected account')

  const issue = async () => {
    const review = await sets.issuePreview(userId, set.id)
    expect(review.blockers).toEqual([])
    expect(review.previewHash).toBeTruthy()
    const issued = await sets.issueStatements(userId, set.id, review.previewHash!, { name: 'Fixture owner', title: 'Owner' })
    return sets.getSnapshot(userId, issued.id)
  }
  const issued = await issue()
  expect(issued.isDraft).toBe(false)
  expect(issued.payload).toMatchObject({
    scope: { accountIds: [reporting.id], personalWorkspaceIds: [] },
    comparatives: { lines: expect.arrayContaining([fy(21_000)]) },
    balanceSheet: { depositsHeldCents: 42_000 },
    notes: { scopeDisclosure: preview.scopeDisclosure, basis: expect.stringContaining('modified cash basis') },
  })

  // A legacy USD lease balance follows the same project scope. Exclusion must
  // not resurrect the tracked lease's fallback or retain untracked balances.
  await db.lease.create({ data: { ...leaseData, currency: 'USD', securityDeposit: '70.00' } })
  expect((await sets.previewStatements(userId, set.id)).preview.balanceSheet.depositsHeldCents).toBe(49_000)
  await db.financialStatementSet.update({ where: { id: set.id }, data: { personalWorkspaceIds: [workspace.id] } })
  const excluded = (await sets.previewStatements(userId, set.id)).preview
  expect(excluded.comparatives?.lines).toContainEqual(fy(13_000))
  expect(excluded.balanceSheet).toMatchObject({ depositsHeldCents: 0, opening: { depositsHeldCents: 0 } })
  const excludedIssue = await issue()
  expect(excludedIssue.payload).toMatchObject({ scope: { personalWorkspaceIds: [workspace.id] }, comparatives: { lines: expect.arrayContaining([fy(13_000)]) } })
  expect(await sets.getSnapshot(userId, issued.id)).toEqual(issued)

  for (const [snapshot, priorFy, deposit] of [[issued, 210, 420], [excludedIssue, 130, 0]] as const) {
    const bytes = buildStatementsWorkbook(snapshot)
    const workbook = XLSX.read(bytes, { type: 'buffer' })
    const rows = (tab: string) => XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[tab], { header: 1 })
    expect(rows('Notes')).toContainEqual(['Deposit project scope', preview.scopeDisclosure.deposits])
    expect(rows('Comparative P&L')).toContainEqual(['Totals', 'Net income', 150, 100, 50, 0.5, priorFy])
    expect(rows('Balance Sheet')).toContainEqual(['Tenant security deposits held', deposit, deposit])
    const pdf = await generateStatementsPdf(snapshot)
    const text = pdfText(pdf)
    expect(text).toContain(preview.scopeDisclosure.deposits)
    expect(text).toContain(`Net income 150.00 100.00 50.00 50.00% ${priorFy}.00`)
    expect(text).toContain(`Tenant security deposits held ${deposit}.00 ${deposit}.00`)
    const stored = await sets.getSnapshot(userId, snapshot.id)
    expect(buildStatementsWorkbook(stored).equals(bytes)).toBe(true)
    expect((await generateStatementsPdf(stored)).equals(pdf)).toBe(true)
  }
})
