/**
 * F2 atomic source capture through POST /api/upload + /api/transactions/import.
 * Only via vitest.source-statements-postgres.config.ts. Synthetic fixtures only.
 */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Account } from '@/generated/prisma/client'
import type { FilePreviewMeta, PreviewRow } from '@/types'

const authState = vi.hoisted(() => ({ userId: '' }))
const jobs = vi.hoisted(() => ({ enqueueJob: vi.fn(async () => 'job-1') }))
vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: authState.userId, sessionClaims: { metadata: { role: 'owner' } } }) }))
vi.mock('@/lib/role-guard', () => ({ resolveIsTenantRole: async () => false }))
vi.mock('@/lib/background-jobs', () => ({ enqueueJob: jobs.enqueueJob }))
vi.mock('@/lib/prisma', () => ({ get prisma() { return appDb } }))

import { adminDb as db, appDb, operatorDb, adminPg } from './fixture-postgres'
import { buildDuplicateHash } from '@/lib/dedup'
import { selectedForImport } from '@/lib/import-preview'
import { POST as upload } from '@/app/api/upload/route'
import { POST as importCommit } from '@/app/api/transactions/import/route'
import { purgeSourceStatementsForOwner } from './purge'
import * as evaluator from './evaluate'
import { readStatementChecks } from './read-checks'
import type { UploadChecks } from './check'

type Meta = FilePreviewMeta
type PV = { data: PreviewRow[]; meta: { perFile: Meta[] }; error: string | null }
type CR = { data: { bankChecks?: UploadChecks; imported: number; batchIds: string[]; perFile: { sourceBatchId?: string | null }[] } | null; error: string | null }
type CRow = { date: string; amount: number; description: string; notes: string | null; category: string | null; skip?: boolean; existingCount?: number; duplicateHash: string; occurrence: number }
const HEADERS = ['Date', 'Description', 'Amount']
const MAP = { dateCol: 'Date', descCol: 'Description', amountCol: 'Amount', amountSign: 'normal' }
type Fx = { userId: string; bankId: string; accountIds: string[]; account: Account }
let fx: Fx
const fxs: Fx[] = []

async function makeOwner(): Promise<Fx> {
  const userId = randomUUID()
  await db.userPreference.create({ data: { userId, businessType: 'personal' } })
  const bank = await db.institutionSchema.create({ data: { name: `Bank ${userId}`, country: 'US', csvMapping: {} } })
  const account = await db.account.create({ data: { userId, name: 'Checking', type: 'CHECKING', institutionSchemaId: bank.id, currency: 'USD' } })
  const created = { userId, bankId: bank.id, accountIds: [account.id], account }
  fxs.push(created); return created
}
async function makeAccount(f: Fx, name: string): Promise<Account> {
  const account = await db.account.create({ data: { userId: f.userId, name, type: 'SAVINGS', institutionSchemaId: f.bankId, currency: 'USD' } })
  f.accountIds.push(account.id); return account
}

beforeEach(async () => {
  fxs.length = 0
  fx = await makeOwner()
  authState.userId = fx.userId
  vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', '1'); vi.stubEnv('ENCRYPTION_SECRET', 'synthetic-source-statement-encryption-secret')
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '0'); vi.stubEnv('PROACTIVE_MONITORS_ENABLED', '0')
  jobs.enqueueJob.mockClear(); jobs.enqueueJob.mockResolvedValue('job-1')
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.useRealTimers()
  for (const f of [...fxs].reverse()) {
    await purgeSourceStatementsForOwner(operatorDb, f.userId)
    await db.$transaction([
      db.periodLock.deleteMany({ where: { userId: f.userId } }),
      db.financialReview.deleteMany({ where: { userId: f.userId } }),
      db.transaction.deleteMany({ where: { accountId: { in: f.accountIds } } }), db.importStatementHeader.deleteMany({ where: { accountId: { in: f.accountIds } } }),
      db.importBatch.deleteMany({ where: { accountId: { in: f.accountIds } } }),
      db.importProfile.deleteMany({ where: { userId: f.userId } }), db.account.deleteMany({ where: { id: { in: f.accountIds } } }),
      db.userPreference.deleteMany({ where: { userId: f.userId } }), db.institutionSchema.delete({ where: { id: f.bankId } }),
    ])
  }
})

const req = (body: unknown) => new Request('http://localhost/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const json = async <T>(r: Response): Promise<T> => (await r.json()) as T
const csv = (rows: string[][], head = 'Date,Description,Amount') => [head, ...rows.map((r) => r.join(','))].join('\n')
const declared = (rows: string[], closing = '1,000.00', head = 'Date,Description,Amount') => [
  'Description,,Summary Amt.', 'Beginning balance as of 2026-12-01,,"1,000.00"',
  `Ending balance as of 2026-12-31,,"${closing}"`, '', head, ...rows,
].join('\n')
const tc = (a: string) => db.transaction.count({ where: { accountId: a } })
const sc = (a: string) => db.sourceStatementBatch.count({ where: { accountId: a } })
const getBatch = (id: string) => db.sourceStatementBatch.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { sourceOrdinal: 'asc' } } } })
const jobCalls = (t?: string) => (jobs.enqueueJob.mock.calls as unknown[][]).filter((c) => !t || c[0] === t).length
async function noWrites(a: string) {
  expect(await Promise.all([tc(a), sc(a), db.importBatch.count({ where: { accountId: a } })])).toEqual([0, 0, 0])
}
async function ok(r: Response) { const b = await json<CR>(r); expect(r.status, b.error ?? '').toBe(200); return b }
async function bad(r: Response) { const b = await json<CR>(r); expect([400, 409]).toContain(r.status); expect(b.error).toBeTruthy(); return b }
const rehash = (r: CRow, a: string) => { r.duplicateHash = buildDuplicateHash({ accountId: a, date: r.date, amount: r.amount, description: r.description, occurrence: r.occurrence }) }

async function preview(a: string, files: { filename: string; text: string; source?: string }[], mapping: Record<string, string> = MAP): Promise<PV> {
  const r = await upload(req({ accountId: a, mapping, files: files.map((f) => ({ source: f.source ?? 'csv', filename: f.filename, csvText: f.text })) }))
  const b = await json<PV>(r)
  expect(r.status, b.error ?? 'preview failed').toBe(200)
  return b
}
const toRow = (r: PreviewRow) => ({
  date: r.date, amount: r.amount, description: r.description, notes: r.notes ?? null, category: r.suggestedCategory ?? null,
  categoryId: r.suggestedCategoryId ?? null, payeeId: r.payeeId ?? null, suggestedProjectId: r.suggestedProjectId,
  matchedRuleId: r.matchedRuleId, projectId: r.projectId, skip: !selectedForImport(r),
  existingCount: r.existingCount, includeOverlap: r.includeOverlap, duplicateHash: r.duplicateHash, occurrence: r.occurrence ?? 0, rawData: r.rawData,
})
function file(p: PV, i = 0, filename = 'statement.csv', o: { source?: string; manifest?: string | false; header?: Meta['statementHeader']; mutate?: (r: CRow, n: number) => void } = {}) {
  const m = p.meta.perFile[i]
  const rows = p.data.filter((r) => (r.fileIndex ?? 0) === i).map(toRow)
  rows.forEach((r, n) => o.mutate?.(r, n))
  const manifest = o.manifest === false ? undefined : o.manifest ?? m.sourceManifest
  const header = o.header === undefined ? m.statementHeader : o.header
  return {
    filename, source: o.source ?? 'csv',
    ...(manifest ? { sourceManifest: manifest } : {}),
    ...(header?.hasDeclaredValues ? { statementHeader: header } : {}),
    rows,
  }
}
async function commit(a: string, files: unknown[], o: { profile?: { headers: string[]; mapping: Record<string, string>; source: string }; sourceAction?: string; replacement?: { supersedesBatchId: string; reasonCode: string } } = {}): Promise<Response> {
  return importCommit(req({
    accountId: a, files, profile: o.profile ?? { headers: HEADERS, mapping: MAP, source: 'csv' },
    ...(o.sourceAction ? { sourceAction: o.sourceAction } : {}),
    ...(o.replacement ? { replacement: o.replacement } : {}),
  }))
}

it('captures a declared CSV atomically, binding declared facts server-side', async () => {
  const a = fx.account.id
  const p = await preview(a, [{ filename: 'statement.csv', text: declared(['2026-12-10,Coffee Shop,-12.50', '2026-12-10,Coffee Shop,-12.50', '2026-12-15,Refund,25.00']) }])
  expect([p.data.length, Boolean(p.meta.perFile[0].sourceManifest), Boolean(p.meta.perFile[0].statementHeader)]).toEqual([3, true, false])
  await noWrites(a)
  const b = await ok(await commit(a, [file(p)]))
  expect(b.data).toMatchObject({ imported: 3 })
  expect(b.data!.bankChecks).toMatchObject({ kind: 'checked', results: [{ status: 'pass', matched: 3, basis: 'DECLARED_PERIOD' }] })
  const batch = await getBatch(b.data!.perFile[0].sourceBatchId!)
  expect(batch).toMatchObject({ accountId: a, fileIndex: 0, fileCount: 1, basis: 'DECLARED_PERIOD', completeness: 'COMPLETE', currency: 'USD', currencyBasis: 'ACCOUNT', inputCount: 3, insertedCount: 3, matchedExistingCount: 0, sourceOnlyCount: 0, excludedCount: 0, lockedCount: 0, unreadableCount: 0, rejectedCount: 0, ambiguousCount: 0, supersedesBatchId: null, reasonCode: null })
  expect([batch.declaredPeriodStart, batch.declaredPeriodEnd].map((d) => d?.toISOString().slice(0, 10))).toEqual(['2026-12-01', '2026-12-31'])
  expect([batch.declaredOpeningBalance, batch.declaredClosingBalance].map((x) => x?.toFixed(2))).toEqual(['1000.00', '1000.00'])
  expect([batch.hasDeclaredOpeningBalance, batch.hasDeclaredClosingBalance, batch.declaredCredits, batch.hasDeclaredCredits]).toEqual([true, true, null, false])
  const ledger = await db.transaction.findMany({ where: { accountId: a } })
  expect(batch.importBatchId).toBe(b.data!.batchIds[0])
  expect(ledger.every((t) => t.importBatchId === batch.importBatchId)).toBe(true)
  expect(batch.lines.map((l) => [l.outcome, l.occurrence, l.amount.toFixed(2), l.descriptionOriginal])).toEqual([
    ['INSERTED', 0, '-12.50', 'Coffee Shop'], ['INSERTED', 1, '-12.50', 'Coffee Shop'], ['INSERTED', 0, '25.00', 'Refund'],
  ])
  expect(new Set(batch.lines.map((l) => l.transactionId))).toEqual(new Set(ledger.map((t) => t.id)))
  expect(batch.lines[1].bankHash).toBe(p.data[1].duplicateHash)
  expect(jobCalls()).toBe(3)
})

it('keeps the import committed if the evaluator throws and rechecks on retry', async () => {
  const a = fx.account.id
  const request = file(await preview(a, [{ filename: 'statement.csv', text: csv([['2026-12-10', 'Coffee', '-12.50']]) }]))
  vi.spyOn(evaluator, 'evaluateStatement').mockImplementationOnce(() => { throw new Error('Private failure') })
  const result = await ok(await commit(a, [request]))
  expect(result.data).toMatchObject({ imported: 1, bankChecks: { kind: 'failed', asOf: expect.any(String) } })
  expect(JSON.stringify(result)).not.toContain('Private failure')
  expect(await Promise.all([tc(a), sc(a)])).toEqual([1, 1])
  const retry = await ok(await commit(a, [request]))
  expect(retry.data!.bankChecks).toMatchObject({ kind: 'checked', results: [{ status: 'pass' }] })
  expect([await tc(a), await sc(a), jobCalls()]).toEqual([1, 1, 3])
})

it('checks overlap including the existing row and checks the intentional replay without a second insert', async () => {
  const a = fx.account.id
  const income = ['2026-12-10', 'Income', '200.00']
  const input = [{ filename: 'statement.csv', text: csv([income, ['2026-12-11', 'Books', '-50.00']]) }]
  await ok(await commit(a, [file(await preview(a, [{ filename: 'statement.csv', text: csv([income]) }]))]))
  for (const sourceAction of ['capture', 'check_existing']) {
    const response = await ok(await commit(a, [file(await preview(a, input))], { sourceAction }))
    expect(response.data).toMatchObject({ imported: sourceAction === 'capture' ? 1 : 0,
      bankChecks: { kind: 'checked', results: [{ status: 'pass', matched: 2, netDifference: '0.00' }] } })
  }
  expect(await Promise.all([tc(a), sc(a)])).toEqual([2, 3])
})

it('replays one delivery concurrently/sequentially; changed choices and expired retries conflict', async () => {
  const a = fx.account.id
  const p = await preview(a, [{ filename: 'statement.csv', text: csv([['2026-12-10', 'Coffee Shop', '-12.50'], ['2026-12-11', 'Books', '-20.00']]) }])
  const [r1, r2] = await Promise.all([commit(a, [file(p)]), commit(a, [file(p)])])
  const b1 = await ok(r1)
  const sid = b1.data!.perFile[0].sourceBatchId
  expect([sid, (await ok(r2)).data!.perFile[0].sourceBatchId]).toEqual([expect.any(String), sid])
  expect(await Promise.all([tc(a), sc(a)])).toEqual([2, 1])
  expect(jobCalls()).toBe(3)
  expect((await ok(await commit(a, [file(p)]))).data!.perFile[0].sourceBatchId).toBe(sid)
  expect([await tc(a), await sc(a), jobCalls()]).toEqual([2, 1, 3])
  expect(await db.importProfile.findFirst({ where: { userId: fx.userId } })).toMatchObject({ useCount: 1 })
  await bad(await commit(a, [file(p, 0, 'statement.csv', { mutate: (r) => { r.notes = 'changed'; r.category = 'Changed' } })]))
  expect(await tc(a) + await sc(a) + jobCalls()).toBe(6)
  vi.setSystemTime(Date.now() + 366 * 86_400_000)
  try { await bad(await commit(a, [file(p)])) } finally { vi.useRealTimers() }
  expect(await tc(a) + await sc(a)).toBe(3)
})

it('multi-file delivery is atomic, keeps equal filenames distinct, and rejects partial reuse', async () => {
  const a = fx.account.id
  const p = await preview(a, [
    { filename: 'statement.csv', text: csv([['2026-12-10', 'Coffee Shop', '-12.50']]) },
    { filename: 'statement.csv', text: csv([['2026-12-11', 'Books', '-20.00']]) },
  ])
  expect(p.meta.perFile[0].sourceManifest).not.toBe(p.meta.perFile[1].sourceManifest)
  await bad(await commit(a, [file(p, 0), file(p, 1, 'statement.csv', { mutate: (r) => { r.existingCount = 99 } })]))
  await noWrites(a)
  expect(jobCalls()).toBe(0)
  const b = await ok(await commit(a, [file(p, 0), file(p, 1)]))
  const ids = b.data!.perFile.map((f) => f.sourceBatchId!)
  expect(ids[0]).not.toBe(ids[1])
  expect(b.data!.bankChecks).toMatchObject({ kind: 'checked', results: ids.map(batchId => ({ batchId, status: 'pass' })) })
  vi.spyOn(evaluator, 'evaluateStatement').mockImplementationOnce(() => { throw new Error('Failure in one file') })
  const retry = await ok(await commit(a, [file(p, 0), file(p, 1)]))
  expect(retry.data!.bankChecks).toMatchObject({ kind: 'checked', results: [{ status: 'failed' }, { status: 'pass' }] })
  const batches = await Promise.all(ids.map(getBatch))
  expect(batches[0].deliveryId).toBe(batches[1].deliveryId)
  expect(batches.map((x) => [x.fileIndex, x.fileCount, x.completeness])).toEqual([[0, 2, 'COMPLETE'], [1, 2, 'COMPLETE']])
  expect(await tc(a)).toBe(2)
  await bad(await commit(a, [file(p, 0)]))
  expect(await tc(a) + await sc(a)).toBe(4)
})

it('rejects a changed review period between signed preview and commit, even with the same account', async () => {
  const a = fx.account.id
  const { id: reviewId } = await db.financialReview.create({ data: {
    userId: fx.userId, accountIds: [a], periodLabel: 'December',
    periodStart: new Date('2026-12-01'), periodEnd: new Date('2026-12-31'),
  } })
  const request = { accountId: a, reviewId }
  const response = await upload(req({ ...request, mapping: MAP,
    files: [{ filename: 'statement.csv', source: 'csv', csvText: 'Date,Description,Amount\n2026-12-10,Coffee,-2.50' }] }))
  expect(response.status).toBe(200)
  const p = await json<PV>(response)
  await db.financialReview.update({ where: { id: reviewId }, data: { periodEnd: new Date('2026-12-30') } })
  const result = await importCommit(req({ ...request, files: [file(p)], sourceAction: 'capture',
    profile: { headers: HEADERS, mapping: MAP, source: 'csv' } }))
  expect(result.status).toBe(409)
  await noWrites(a)
})

it('accepts the mapper’s filtered headers and captures alongside interval coverage', async () => {
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '1')
  const a = fx.account.id
  const text = declared(['2026-12-10,Coffee,-12.50,'], '987.50', 'Date,Description,Amount,')
  const p = await preview(a, [{ filename: 'statement.csv', text }])
  const result = await ok(await commit(a, [file(p)], { sourceAction: 'capture' }))
  expect(await db.importStatementHeader.count({ where: { accountId: a } })).toBe(1)
  expect((await getBatch(result.data!.perFile[0].sourceBatchId!)).completeness).toBe('COMPLETE')
})

it('checks existing entries on an intentional all-duplicate repeat, including moved/edited rows', async () => {
  const a = fx.account.id
  const text = csv([['2026-12-10', 'Coffee Shop', '-12.50'], ['2026-12-11', 'Books', '-20.00']])
  const p = await preview(a, [{ filename: 'statement.csv', text }])
  await bad(await commit(a, [file(p)], { sourceAction: 'check_existing' }))
  await noWrites(a)
  const first = await ok(await commit(a, [file(p)]))
  const firstId = first.data!.perFile[0].sourceBatchId
  const [coffee, books] = await db.transaction.findMany({ where: { accountId: a }, orderBy: { date: 'asc' } })
  await db.transaction.update({ where: { id: coffee.id }, data: { description: 'Edited Coffee', date: new Date('2027-01-15'), notes: 'owner edited' } })
  await db.transaction.update({ where: { id: books.id }, data: { category: 'Owner category', notes: 'keep me' } })
  await db.transactionSplit.createMany({ data: ['-8.50', '-11.50'].map((amount, sortOrder) => ({
    transactionId: books.id, userId: fx.userId, amount, sortOrder, notes: 'Owner split',
  })) })
  const splits = () => db.transactionSplit.findMany({ where: { transactionId: books.id }, orderBy: { sortOrder: 'asc' } })
  const beforeSplits = await splits()
  const before = await db.account.findUniqueOrThrow({ where: { id: a } })
  jobs.enqueueJob.mockClear()
  const p2 = await preview(a, [{ filename: 'statement.csv', text }])
  expect(p2.data.map((r) => r.isDuplicate)).toEqual([true, true])
  await bad(await commit(a, [file(p2, 0, 'statement.csv', { manifest: false })], { sourceAction: 'check_existing' }))
  expect(await sc(a) + jobCalls()).toBe(1)
  const b = await ok(await commit(a, [file(p2)], { sourceAction: 'check_existing' }))
  expect(b.data).toMatchObject({ imported: 0 })
  const sid = b.data!.perFile[0].sourceBatchId
  expect(b.data!.bankChecks).toMatchObject({ kind: 'checked', results: [{ status: 'difference', matched: 1,
    changed: [{ ledger: { id: coffee.id, date: '2027-01-15' } }], extra: [] }] })
  expect(sid).not.toBe(firstId)
  const batch = await getBatch(sid!)
  expect(batch).toMatchObject({ basis: 'OBSERVED_SPAN', completeness: 'COMPLETE', inputCount: 2, insertedCount: 0, matchedExistingCount: 2 })
  expect(batch.lines.map((l) => l.outcome)).toEqual(['MATCHED_EXISTING', 'MATCHED_EXISTING'])
  expect(batch.lines.map((l) => l.transactionId)).toEqual([coffee.id, books.id])
  const coffeeAfter = await db.transaction.findUniqueOrThrow({ where: { id: coffee.id } })
  expect([coffeeAfter.description, coffeeAfter.notes, coffeeAfter.date.toISOString().slice(0, 10)]).toEqual(['Edited Coffee', 'owner edited', '2027-01-15'])
  expect(await db.transaction.findUniqueOrThrow({ where: { id: books.id } })).toMatchObject({ category: 'Owner category', notes: 'keep me' })
  expect(await splits()).toEqual(beforeSplits)
  expect(await tc(a) + jobCalls()).toBe(2)
  expect((await db.account.findUniqueOrThrow({ where: { id: a } })).lastImportAt?.toISOString()).toBe(before.lastImportAt?.toISOString())
  const stale = await preview(a, [{ filename: 'statement.csv', text }])
  await db.transaction.delete({ where: { id: books.id } })
  await bad(await commit(a, [file(stale)], { sourceAction: 'check_existing' }))
  expect(await Promise.all([tc(a), sc(a)])).toEqual([1, 2])
  expect(jobCalls()).toBe(0)
})

it('counts locked and owner-excluded rows without writing a line for the locked row', async () => {
  const a = fx.account.id
  await db.periodLock.create({ data: { userId: fx.userId, lockedThroughDate: new Date('2026-12-10'), reason: 'Closed', source: 'SETTINGS' } })
  const p = await preview(a, [{ filename: 'statement.csv', text: csv([['2026-12-05', 'Locked Coffee', '-5.00'], ['2026-12-11', 'Excluded Books', '-20.00'], ['2026-12-15', 'New Rent', '-900.00']]) }])
  expect(p.data.map((r) => r.locked)).toEqual([true, false, false])
  const b = await ok(await commit(a, [file(p, 0, 'statement.csv', { mutate: (r, n) => { if (n === 1) r.skip = true } })]))
  expect(b.data).toMatchObject({ imported: 1 })
  const batch = await getBatch(b.data!.perFile[0].sourceBatchId!)
  expect(batch).toMatchObject({ inputCount: 3, insertedCount: 1, excludedCount: 1, lockedCount: 1, matchedExistingCount: 0, sourceOnlyCount: 0, unreadableCount: 0, rejectedCount: 0, ambiguousCount: 0, completeness: 'INCOMPLETE' })
  expect(batch.lines.map((l) => [l.sourceOrdinal, l.outcome, l.transactionId === null])).toEqual([[1, 'EXCLUDED_OWNER', true], [2, 'INSERTED', false]])
  expect([batch.lines.map((l) => l.descriptionOriginal), (await db.transaction.findMany({ where: { accountId: a } })).map((t) => t.description)]).toEqual([['Excluded Books', 'New Rent'], ['New Rent']])
})

it('rejects tampered row, tampered declared header, and a manifest used on another account', async () => {
  const a = fx.account.id
  const p = await preview(a, [{ filename: 'statement.csv', text: csv([['2026-12-10', 'Coffee Shop', '-12.50']]) }])
  await bad(await commit(a, [file(p)], { profile: { headers: ['Other'], mapping: MAP, source: 'csv' } }))
  await bad(await commit(a, [file(p, 0, 'statement.csv', { mutate: (r) => { r.description = 'Tampered'; rehash(r, a) } })]))
  await noWrites(a)
  const other = await makeOwner()
  authState.userId = other.userId; vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '1')
  const dp = await preview(other.account.id, [{ filename: 'statement.csv', text: declared(['2026-12-10,Coffee Shop,-12.50']) }])
  const header = dp.meta.perFile[0].statementHeader!
  expect(header).toMatchObject({ periodStart: '2026-12-01', hasDeclaredValues: true })
  await bad(await commit(other.account.id, [file(dp, 0, 'statement.csv', { header: { ...header, periodStart: '2026-11-01' } })]))
  await noWrites(other.account.id)
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '0'); authState.userId = fx.userId
  const second = await makeAccount(fx, 'Savings')
  await bad(await commit(second.id, [file(p, 0, 'statement.csv', { mutate: (r) => rehash(r, second.id) })]))
  await noWrites(a)
  await noWrites(second.id)
})

it('refuses out-of-scope and internally inconsistent replacements; a clean one is source-only', async () => {
  const a = fx.account.id
  const head = 'Date,Memo,Notes,Amount'
  const wrong = { dateCol: 'Date', descCol: 'Notes', amountCol: 'Amount', amountSign: 'normal' }
  const right = { dateCol: 'Date', descCol: 'Memo', amountCol: 'Amount', amountSign: 'normal' }
  const profile = (mapping: Record<string, string>) => ({ headers: head.split(','), mapping, source: 'csv' })
  const wrongRows = ['2026-12-10,Real Coffee,ref-1,-12.50', '2026-12-11,Real Books,ref-2,-20.00']
  const rightRows = wrongRows
  const pw = await preview(a, [{ filename: 'statement.csv', text: declared(wrongRows, '967.50', head) }], wrong)
  const pre = (await ok(await commit(a, [file(pw)], { profile: profile(wrong) }))).data!.perFile[0].sourceBatchId!
  const ledgerBefore = (await db.transaction.findMany({ where: { accountId: a }, orderBy: { date: 'asc' } })).map((t) => [t.id, t.description])
  const before = await db.account.findUniqueOrThrow({ where: { id: a } })
  jobs.enqueueJob.mockClear()
  const attempt = async (rows: string[], closing = '967.50') => {
    const pp = await preview(a, [{ filename: 'statement.csv', text: declared(rows, closing, head) }], right)
    return commit(a, [file(pp)], { profile: profile(right), replacement: { supersedesBatchId: pre, reasonCode: 'WRONG_MAPPING' } })
  }
  await bad(await attempt(['2026-12-10,Real Coffee,ref-1,-13.50', rightRows[1]]))
  await bad(await attempt(['2027-01-10,Real Coffee,ref-1,-12.50', '2027-01-11,Real Books,ref-2,-20.00']))
  await bad(await attempt(rightRows, '999.00'))
  expect(await sc(a) + jobCalls()).toBe(1)
  const attempts = await Promise.all([attempt(rightRows), attempt(rightRows)])
  expect(attempts.map(r => r.status).sort()).toEqual([200, 409])
  const b = await ok(attempts.find(r => r.ok)!)
  const successor = await getBatch(b.data!.perFile[0].sourceBatchId!)
  expect(successor).toMatchObject({ supersedesBatchId: pre, reasonCode: 'WRONG_MAPPING', importBatchId: null, inputCount: 2, insertedCount: 0, matchedExistingCount: 0, sourceOnlyCount: 2, completeness: 'COMPLETE' })
  expect(successor.lines.map((l) => [l.outcome, l.transactionId, l.descriptionOriginal])).toEqual([['SOURCE_ONLY', null, 'Real Coffee'], ['SOURCE_ONLY', null, 'Real Books']])
  expect((await db.transaction.findMany({ where: { accountId: a }, orderBy: { date: 'asc' } })).map((t) => [t.id, t.description])).toEqual(ledgerBefore)
  expect(await db.importBatch.count({ where: { accountId: a } }) + jobCalls()).toBe(1)
  expect((await db.account.findUniqueOrThrow({ where: { id: a } })).lastImportAt?.toISOString()).toBe(before.lastImportAt?.toISOString())
  await bad(await attempt(rightRows))
  expect(await tc(a) + await sc(a)).toBe(4)
})

it('rejects a foreign predecessor as not found and allows a same-account linked replacement', async () => {
  const a = fx.account.id
  const input = [{ filename: 'statement.csv', text: csv([['2026-12-10', 'Coffee', '-12.50']]) }]
  const first = await ok(await commit(a, [file(await preview(a, input))]))
  const id = first.data!.perFile[0].sourceBatchId!
  const options = { replacement: { supersedesBatchId: id, reasonCode: 'CORRECTED_FILE' } }
  const other = await makeOwner()
  authState.userId = other.userId
  const b = other.account.id
  expect((await commit(b, [file(await preview(b, input))], options)).status).toBe(404)
  await noWrites(b)
  authState.userId = fx.userId
  const request = file(await preview(a, input))
  const result = await ok(await commit(a, [request], options))
  const firstLink = (await getBatch(id)).lines[0].transactionId!
  await db.transaction.update({ where: { id: firstLink }, data: { amount: '-14.00' } })
  const retry = await ok(await commit(a, [request], options))
  const { bankChecks: original, ...receipt } = result.data!
  const { bankChecks: current, ...secondReceipt } = retry.data!
  expect(secondReceipt).toEqual(receipt)
  expect(original).toMatchObject({ kind: 'checked', results: [{ status: 'pass' }] })
  expect(current).toMatchObject({ kind: 'checked', results: [{ status: 'difference',
    changed: [{ ledger: { id: firstLink, amount: '-14.00' } }] }] })
  const batch = await getBatch(result.data!.perFile[0].sourceBatchId!)
  expect(batch.lines[0]).toMatchObject({ outcome: 'MATCHED_EXISTING', transactionId: (await getBatch(id)).lines[0].transactionId })
  expect(await Promise.all([tc(a), sc(a)])).toEqual([1, 2])
})

it('only a later captured insertion repairs a source-only correction, never a deleted explicit link', async () => {
  const a = fx.account.id
  const uploadFile = async () => file(await preview(a, [{ filename: 'statement.csv', text: csv([['2026-12-10', 'Coffee', '-12.50']]) }]))
  const first = await ok(await commit(a, [await uploadFile()]))
  const id = first.data!.perFile[0].sourceBatchId!
  await db.transaction.deleteMany({ where: { accountId: a } })
  const replacement = await ok(await commit(a, [await uploadFile()], {
    replacement: { supersedesBatchId: id, reasonCode: 'CORRECTED_FILE' },
  }))
  expect(replacement.data!.bankChecks).toMatchObject({ kind: 'checked', results: [{ status: 'difference', missing: [{ description: 'Coffee' }] }] })
  const correction = replacement.data!.perFile[0].sourceBatchId!
  const next = await ok(await commit(a, [await uploadFile()]))
  const linked = next.data!.perFile[0].sourceBatchId!
  expect((await readStatementChecks(appDb, fx.userId, a, [correction]))[0].status).toBe('pass')
  await db.transaction.deleteMany({ where: { accountId: a } })
  await ok(await commit(a, [await uploadFile()]))
  const newId = (await db.transaction.findFirstOrThrow({ where: { accountId: a } })).id
  expect(await readStatementChecks(appDb, fx.userId, a, [linked])).toMatchObject([
    { status: 'difference', missing: [{ description: 'Coffee', possibleRepairId: newId }] },
  ])
})

it('rolls back ledger and batch when the evidence line write fails', async () => {
  const a = fx.account.id
  const p = await preview(a, [{ filename: 'statement.csv', text: csv([['2026-12-10', 'Private memo', '-12.50']]) }])
  await adminPg.query(`ALTER TABLE "SourceStatementLine" ADD CONSTRAINT f2_reject CHECK (false) NOT VALID`)
  try {
    const result = await bad(await commit(a, [file(p)], { sourceAction: 'capture' }))
    expect(result.error).toMatch(/statement could not be saved/i)
    expect(result.error).not.toContain('Private memo')
    await noWrites(a)
    expect(jobCalls()).toBe(0)
  } finally {
    await adminPg.query(`ALTER TABLE "SourceStatementLine" DROP CONSTRAINT f2_reject`)
  }
})

it('denies a drifted role before writes and rolls back a short ledger insert', async () => {
  const a = fx.account.id
  const p = await preview(a, [{ filename: 'statement.csv', text: csv([['2026-12-10', 'Coffee', '-12.50']]) }])
  await adminPg.query('GRANT DELETE ON "SourceStatementLine" TO backoffice_app')
  try {
    expect((await commit(a, [file(p)])).status).toBe(503)
    await noWrites(a)
  } finally {
    await adminPg.query('REVOKE DELETE ON "SourceStatementLine" FROM backoffice_app')
  }
  await adminPg.query(`CREATE FUNCTION f2_skip_insert() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RETURN NULL; END$$;
    CREATE TRIGGER f2_skip_insert BEFORE INSERT ON "Transaction" FOR EACH ROW EXECUTE FUNCTION f2_skip_insert()`)
  try {
    await bad(await commit(a, [file(p)]))
    await noWrites(a)
    expect(jobCalls()).toBe(0)
  } finally {
    await adminPg.query('DROP TRIGGER f2_skip_insert ON "Transaction"; DROP FUNCTION f2_skip_insert()')
  }
})

it('links occurrence holes to actual IDs when a surviving repeat occupies slot 1', async () => {
  const a = fx.account.id
  const text = csv(Array(2).fill(['2026-12-10', 'Coffee', '-12.50']))
  const p = await preview(a, [{ filename: 'statement.csv', text }])
  const original = await ok(await commit(a, [file(p)]))
  const [deleted, survivor] = (await getBatch(original.data!.perFile[0].sourceBatchId!)).lines
  await db.transaction.delete({ where: { id: deleted.transactionId! } })
  const repeat = await preview(a, [{ filename: 'statement.csv', text }])
  const upload = file(repeat)
  upload.rows[1].skip = false
  upload.rows[1].includeOverlap = true
  const result = await ok(await commit(a, [upload]))
  const batch = await getBatch(result.data!.perFile[0].sourceBatchId!)
  const inserted = await db.transaction.findFirstOrThrow({ where: { importBatchId: batch.importBatchId } })
  expect(inserted.duplicateHash).toBe(deleted.bankHash)
  expect(batch.lines.map(l => [l.outcome, l.transactionId, l.bankHash])).toEqual([
    ['MATCHED_EXISTING', survivor.transactionId, deleted.bankHash], ['INSERTED', inserted.id, survivor.bankHash],
  ])
})

it('rejects an in-flight source action after the flag is disabled, then imports legacy', async () => {
  const a = fx.account.id
  const text = csv([['2026-12-10', 'Coffee Shop', '-12.50'], ['2026-12-11', 'Books', '-20.00']])
  const p = await preview(a, [{ filename: 'statement.csv', text }])
  vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', '0')
  await bad(await commit(a, [file(p)], { sourceAction: 'check_existing' }))
  await noWrites(a)
  expect(jobCalls()).toBe(0)
  const p2 = await preview(a, [{ filename: 'statement.csv', text }])
  expect(p2.meta.perFile[0].sourceManifest).toBeFalsy()
  const b = await ok(await commit(a, [file(p2, 0, 'statement.csv', { manifest: false })]))
  expect(b.data).toMatchObject({ imported: 2 })
  expect(b.data).not.toHaveProperty('bankChecks')
  expect(b.data!.perFile[0].sourceBatchId).toBeFalsy()
  expect(await tc(a) + await sc(a)).toBe(2)
})

it('rejects replacement while the flag is off with 409 and zero ledger or source writes', async () => {
  const a = fx.account.id
  const text = csv([['2026-12-10', 'Coffee Shop', '-12.50'], ['2026-12-11', 'Books', '-20.00']])
  const first = await ok(await commit(a, [file(await preview(a, [{ filename: 'statement.csv', text }]))]))
  const predecessorId = first.data!.perFile[0].sourceBatchId!
  const ledgerBefore = await tc(a)
  const sourceBefore = await sc(a)
  const importBatchesBefore = await db.importBatch.count({ where: { accountId: a } })
  const linesBefore = await db.sourceStatementLine.count({ where: { accountId: a } })
  jobs.enqueueJob.mockClear()
  const p2 = await preview(a, [{ filename: 'statement.csv', text }])
  vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', '0')
  const result = await commit(a, [file(p2)], {
    replacement: { supersedesBatchId: predecessorId, reasonCode: 'WRONG_MAPPING' },
  })
  expect(result.status).toBe(409)
  expect(await tc(a)).toBe(ledgerBefore)
  expect(await sc(a)).toBe(sourceBefore)
  expect(await db.importBatch.count({ where: { accountId: a } })).toBe(importBatchesBefore)
  expect(await db.sourceStatementLine.count({ where: { accountId: a } })).toBe(linesBefore)
  expect(jobCalls()).toBe(0)
})

it('treats a missing manifest as an ordinary legacy import while enabled', async () => {
  const a = fx.account.id
  const p = await preview(a, [{ filename: 'statement.csv', text: csv([['2026-12-10', 'Coffee Shop', '-12.50'], ['2026-12-11', 'Books', '-20.00']]) }])
  expect(p.meta.perFile[0].sourceManifest).toEqual(expect.any(String))
  await bad(await commit(a, [file(p, 0, 'statement.csv', { manifest: false })], { sourceAction: 'capture' }))
  await noWrites(a)
  const b = await ok(await commit(a, [file(p, 0, 'statement.csv', { manifest: false })]))
  expect(b.data).toMatchObject({ imported: 2 })
  expect(b.data!.perFile[0].sourceBatchId).toBeFalsy()
  expect(await tc(a) + await sc(a)).toBe(2)
})

it('takes no source snapshot for any file of a mixed csv+excel request', async () => {
  const a = fx.account.id
  const p = await preview(a, [
    { filename: 'statement.csv', source: 'csv', text: csv([['2026-12-10', 'Coffee Shop', '-12.50']]) },
    { filename: 'sheet.xlsx', source: 'excel', text: csv([['2026-12-11', 'Excel Books', '-20.00']]) },
  ])
  expect(p.meta.perFile.map((f) => Boolean(f.sourceManifest))).toEqual([false, false])
  const b = await ok(await commit(a, [
    file(p, 0, 'statement.csv', { source: 'csv', manifest: false }),
    file(p, 1, 'sheet.xlsx', { source: 'excel', manifest: false }),
  ]))
  expect(b.data).toMatchObject({ imported: 2 })
  expect(b.data!.perFile.map((f) => Boolean(f.sourceBatchId))).toEqual([false, false])
  expect(b.data!.bankChecks).toMatchObject({ kind: 'unavailable' })
  expect(await Promise.all([tc(a), sc(a), db.sourceStatementLine.count({ where: { accountId: a } })])).toEqual([2, 0, 0])
})
