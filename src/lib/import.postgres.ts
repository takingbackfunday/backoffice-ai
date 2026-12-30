import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { build } from 'esbuild'
import { chromium, type Page } from 'playwright-core'
import type { UploadFile } from '@/types'
import { buildDuplicateHash } from './dedup'
import { prisma as db } from './prisma'
import { POST as preview } from '@/app/api/upload/route'
import { POST as commit } from '@/app/api/transactions/import/route'
import { POST as payeeOffer } from '@/app/api/rules/payee/route'

vi.mock('./prisma', async () => {
  const { PrismaClient } = await import('@/generated/prisma/client')
  const { PrismaPg } = await import('@prisma/adapter-pg')
  return { prisma: new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.SPLITS_TEST_DATABASE_URL }) }) }
})
vi.mock('@clerk/nextjs/server', () => ({ auth: () => ({ userId, sessionClaims: { metadata: { role: 'owner' } } }) }))
vi.mock('@/lib/background-jobs', () => ({ enqueueJob: vi.fn() }))
let userId: string, accountId: string, oak: string, pine: string
const mapping = { dateCol: 'Date', descCol: 'Description', amountCol: 'Amount', amountSign: 'normal' }
const date = '2026-12-10', description = 'Cleaning', amount = -60
const file = (...memos: string[]) => ({ filename: 'export.csv', csvText: 'Date,Description,Amount\n' +
  memos.map(memo => `${date},${memo},${amount}`).join('\n') })
const request = (files: unknown[]) => new Request('http://localhost/', { method: 'POST', body: JSON.stringify({ accountId, files, mapping }) })
const read = async (...memos: string[]) => (await (await preview(request([file(...memos)]))).json()).data
const write = (rows: unknown[]) => commit(request([{ filename: 'export.csv', rows }]))

async function withMapper(
  files: (ReturnType<typeof file> & { source?: UploadFile['source'] })[],
  run: (page: Page, previewPayload: unknown) => Promise<void>,
) {
  const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import {createRoot} from 'react-dom/client'
      import {ColumnMapper} from '@/components/upload/column-mapper'
      import {useUploadStore} from '@/stores/upload-store'
      const store = useUploadStore.getState()
      store.setAccountId(${JSON.stringify(accountId)})
      store.addFiles(${JSON.stringify(files)}.map(f => ({source:'csv', ...f, headers:['Date','Description','Amount']})))
      createRoot(document.body).render(<ColumnMapper accounts={[{id:${JSON.stringify(accountId)},name:'Checking',currency:'USD',institution:{name:'Bank'}}]} onStartOver={()=>{}} />)
    ` } })
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(5000)
    const errors: Error[] = []
    page.on('pageerror', e => errors.push(e))
    await page.route('**/*', async route => {
      const path = new URL(route.request().url()).pathname
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body></body>' })
      if (!['/api/upload', '/api/transactions/import'].includes(path)) return route.fulfill({ json: { data: [] } })
      const response = await (path === '/api/upload' ? preview : commit)(new Request('http://localhost/', {
        method: 'POST', body: route.request().postData(),
      }))
      await route.fulfill({ status: response.status, json: await response.json() })
    })
    await page.goto('http://localhost/')
    const previewed = page.waitForResponse('**/api/upload')
    await page.addScriptTag({ content: js.outputFiles[0].text })
    const response = await previewed
    expect(response.ok()).toBe(true)
    expect(errors).toEqual([])
    await run(page, await response.json())
    expect(errors).toEqual([])
  } finally { await browser.close() }
}

beforeEach(async () => {
  userId = randomUUID()
  await db.userPreference.create({ data: { userId, businessType: 'property' } })
  const bank = await db.institutionSchema.create({ data: { name: userId, csvMapping: {}, country: 'US' } })
  accountId = (await db.account.create({ data: { name: 'Checking', userId, type: 'CHECKING', institutionSchemaId: bank.id } })).id
  ;[oak, pine] = await Promise.all(['Oak', 'Pine'].map(async name => (await db.project.create({
    data: { userId, name, slug: name, type: 'PROPERTY' },
  })).id))
  await db.categorizationRule.create({ data: { userId, name: 'Cleaning', categoryName: 'Fee', projectId: pine,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Cleaning' }] } } })
})
afterEach(() => vi.unstubAllEnvs())
afterAll(() => db.$disconnect())

it('skips a rule assignment that is unavailable for personal mode and warns instead of rejecting the import', async () => {
  userId = randomUUID()
  await db.userPreference.create({ data: { userId, businessType: 'personal' } })
  const bank = await db.institutionSchema.create({ data: { name: userId, csvMapping: {}, country: 'US' } })
  accountId = (await db.account.create({ data: { name: 'Personal Checking', userId, type: 'CHECKING', institutionSchemaId: bank.id } })).id
  const legacyProperty = await db.project.create({ data: { userId, name: 'Talco', slug: 'talco', type: 'PROPERTY' } })
  await db.categorizationRule.create({ data: { userId, name: 'Cleaning legacy', categoryName: 'Fee', projectId: legacyProperty.id,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Cleaning' }] } } })
  const res = await preview(request([file('Cleaning')]))
  const { data: rows, meta } = await res.json()
  expect(meta).toMatchObject({ businessType: 'personal', skippedAssignmentRuleCount: 1 })
  expect(rows[0].suggestedProjectId).toBeNull()

  const saved = await (await write(rows)).json()
  expect(saved.error).toBeNull()
  expect(saved.data).toMatchObject({ imported: 1, skippedAssignmentRuleCount: 1 })
  const stored = await db.transaction.findFirstOrThrow({ where: { accountId } })
  expect(stored.projectId).toBeNull()
})

it('serializes competing imports; a moved and edited duplicate keeps the original assignment', async () => {
  const rows = await read(description, description)
  const attempts = await Promise.all([write(rows), write(rows)])
  expect(await Promise.all(attempts.map(async r => (await r.json()).data.imported))).toEqual(expect.arrayContaining([0, 2]))
  expect(await db.importBatch.count({ where: { accountId } })).toBe(1)
  await db.transaction.updateMany({ where: { accountId }, data: { date: new Date('2024-01-01'), description: 'Edited' } })
  expect((await read(description, description)).every((r: { isDuplicate: boolean }) => r.isDuplicate)).toBe(true)
  expect((await (await write(rows.map((r: object) => ({ ...r, projectId: oak })))).json()).data.imported).toBe(0)
  expect(await db.transaction.count({ where: { accountId, projectId: pine } })).toBe(2)
})

it('rejects preview and commit for an account archived after the preview opened', async () => {
  const rows = await read(description)
  await db.account.update({ where: { id: accountId }, data: { archivedAt: new Date() } })
  const previewRes = await preview(request([file(description)]))
  expect(previewRes.status).toBe(409)
  expect(await previewRes.json()).toMatchObject({ code: 'ACCOUNT_ARCHIVED' })
  const commitRes = await write(rows)
  expect(commitRes.status).toBe(409)
  expect(await commitRes.json()).toMatchObject({ code: 'ACCOUNT_ARCHIVED' })
  expect(await db.transaction.count({ where: { accountId } })).toBe(0)
  expect(await db.importBatch.count({ where: { accountId } })).toBe(0)
  await db.account.update({ where: { id: accountId }, data: { archivedAt: null } })
  expect((await (await write(rows)).json()).data).toMatchObject({ imported: 1 })
})

it('rejects new ambiguity and stale suggestions; skips locked rows independently', async () => {
  const stale = await read(description, description)
  expect((await write(await read(description))).status).toBe(200)
  expect((await write(stale)).status).toBe(409)
  const suggested = await read('Cleaning 2')
  await db.categorizationRule.updateMany({ where: { userId }, data: { isActive: false } })
  expect((await write(suggested)).status).toBe(409)
  await db.periodLock.create({ data: { userId, lockedThroughDate: new Date(date), reason: 'Closed', source: 'manual' } })
  const files = [{ ...file('Locked', 'New'), csvText: file('Locked', 'New').csvText.replace(`${date},New`, '2026-12-11,New') }]
  const { data: rows } = await (await preview(request(files))).json()
  expect(rows[0].locked).toBe(true)
  expect((await (await write(rows)).json()).data).toMatchObject({ imported: 1, lockedRows: { count: 1 } })
})

it('replays identical filenames, owner overrides, clear, rule, file defaults and sparse overlap choices through the real mapper', async () => {
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '0')
  await write(await read(description))
  const files = [file(description, description, description, 'Cleaning 2', 'Cleaning 3', 'Other'),
    file(description, description, 'Cleaning 4', 'Another')]
  await withMapper(files, async page => {
    await page.getByLabel(/File default/).first().selectOption(oak)
    await page.getByLabel(/File default/).last().selectOption(pine)
    await page.getByLabel('Include possible repeat, row 3').check()
    expect(await page.getByLabel('Include possible repeat, row 8').count()).toBe(0)
    await page.getByLabel(/, row 4$/).selectOption('')
    await page.getByLabel(/, row 5$/).selectOption(oak)
    const ready = page.waitForResponse('**/api/transactions/import')
    await page.getByRole('button', { name: 'Import 6 new transactions' }).click()
    const response = await ready
    for (const payload of response.request().postDataJSON().files) expect(payload).not.toHaveProperty('statementHeader')
    expect((await response.json()).data).toMatchObject({ imported: 6, duplicates: 3, excluded: 1 })
    const rows = await db.transaction.findMany({ where: { accountId } })
    expect(rows).toHaveLength(7)
    expect(rows.find(r => r.description === 'Cleaning 2')?.projectId).toBeNull()
    expect(rows.find(r => r.description === 'Cleaning 3')?.projectId).toBe(oak)
    expect(rows.find(r => r.description === 'Other')?.projectId).toBe(oak)
    expect(rows.find(r => r.description === 'Another')?.projectId).toBe(pine)
    expect(rows.filter(r => r.description === description).map(r => r.duplicateHash).sort()).toEqual(
      [0, 1].map(occurrence => buildDuplicateHash({ date, amount, description, accountId, occurrence })).sort())
    const again = await read(description, description, description)
    expect(again.map((r: { isDuplicate: boolean }) => r.isDuplicate)).toEqual([true, true, false])
    expect(again[2].overlapWarning).toBe(true)
    expect((await (await write(again.map((r: object) => ({ ...r, skip: true })))).json()).data.imported).toBe(0)
  })
})

it('preserves each declared statement and its source across repeated filenames and mixed formats', async () => {
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '1')
  const statement = (memo: string, start: string) => [
    'Description,,Summary Amt.',
    `Beginning balance as of ${start},,"1,000.00"`,
    'Ending balance as of 2026-12-31,,"940.00"',
    '',
    file(memo).csvText,
  ].join('\n')

  // All three transactions are on Dec 10; neither date boundary can come from the rows.
  await withMapper([
    { filename: 'export.csv', csvText: statement('Dated statement', '2026-12-01') },
    file('No header'),
    { filename: 'sheet.xlsx', source: 'excel', csvText: statement('Workbook', '2026-12-05') },
  ], async (page, previewPayload) => {
    expect(previewPayload).toMatchObject({ meta: { perFile: [
      { filename: 'export.csv', statementHeader: {
        periodStart: '2026-12-01', periodEnd: '2026-12-31',
        declaredOpeningBalance: 1000, declaredClosingBalance: 940, hasDeclaredValues: true,
      } },
      { filename: 'export.csv', statementHeader: {
        periodStart: null, periodEnd: null, hasDeclaredValues: false,
      } },
      { filename: 'sheet.xlsx', statementHeader: { periodStart: '2026-12-05', periodEnd: '2026-12-31' } },
    ] } })
    const ready = page.waitForResponse('**/api/transactions/import')
    await page.getByRole('button', { name: 'Import 3 new transactions' }).click()
    expect((await (await ready).json()).data).toMatchObject({ imported: 3 })
  })

  const rows = await db.transaction.findMany({
    where: { accountId }, orderBy: { description: 'asc' },
    select: { description: true, importBatch: { select: { statementHeader: true } } },
  })
  expect(rows).toMatchObject([
    { description: 'Dated statement', importBatch: { statementHeader: {
      accountId, currency: 'USD', source: 'csv',
      periodStart: new Date('2026-12-01'), periodEnd: new Date('2026-12-31'),
    } } },
    { description: 'No header', importBatch: { statementHeader: null } },
    { description: 'Workbook', importBatch: { statementHeader: {
      accountId, currency: 'USD', source: 'xlsx',
      periodStart: new Date('2026-12-05'), periodEnd: new Date('2026-12-31'),
    } } },
  ])
  expect(rows[0].importBatch?.statementHeader?.declaredOpeningBalance?.toFixed(2)).toBe('1000.00')
  expect(rows[0].importBatch?.statementHeader?.declaredClosingBalance?.toFixed(2)).toBe('940.00')
})

it('refuses drifted browser auto-suggested category/payee atomically and imports after a fresh preview', async () => {
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '0')
  const [p1, p2] = await Promise.all(['First Vendor', 'Second Vendor'].map(name =>
    db.payee.create({ data: { userId, name } })))
  const rule = await db.categorizationRule.findFirstOrThrow({ where: { userId } })
  await db.categorizationRule.update({ where: { id: rule.id }, data: { payeeId: p1.id } })

  // Preview in the real mapper (explicit project oak), then change Payee and
  // category under the SAME rule id and unchanged project target.
  await withMapper([file(description)], async page => {
    await page.getByText('First Vendor', { exact: true }).waitFor()
    await page.getByLabel(/, row 1$/).selectOption(oak)
    await db.categorizationRule.update({
      where: { id: rule.id }, data: { categoryName: 'Supplies', payeeId: p2.id },
    })
    const ready = page.waitForResponse('**/api/transactions/import')
    await page.getByRole('button', { name: 'Import 1 new transactions' }).click()
    const response = await ready
    // The real submit hook sent category, payeeId and the auto-suggestion marker.
    const sent = response.request().postDataJSON().files[0].rows[0]
    expect(sent).toMatchObject({
      autoSuggested: true, category: 'Fee', payeeId: p1.id, suggestedPayeeName: 'First Vendor', projectId: oak, matchedRuleId: rule.id,
    })
    expect(response.status()).toBe(409)
    await page.getByText('Import data is out of date — please refresh the preview.').waitFor({ state: 'visible' })
  })
  // Atomic refusal: no transactions, batches or account import timestamps.
  expect(await db.transaction.count({ where: { accountId } })).toBe(0)
  expect(await db.importBatch.count({ where: { accountId } })).toBe(0)
  expect((await db.account.findUniqueOrThrow({ where: { id: accountId } })).lastImportAt).toBeNull()

  // A fresh preview reviews the current suggestions and commits successfully,
  // including a Payee-only rule whose category stays null (never '').
  vi.stubEnv('ENCRYPTION_SECRET', randomUUID())
  const draft = {
    draftId: randomUUID(), payeeId: p1.id, categoryId: null, priority: 10,
    variants: ['TransferOnly', 'Vendor*online'],
    scope: { accountIds: [accountId], dateFrom: '2026-11-01', dateTo: '2026-11-30' },
  }
  const offer = (body: object) => payeeOffer(new Request('http://localhost/api/rules/payee', {
    method: 'POST', body: JSON.stringify({ ...draft, ...body }),
  }))
  const proposal = await offer({ action: 'preview' })
  expect(proposal.status).toBe(200)
  const { previewHash, expiresAt } = await proposal.json()
  const saved = await offer({ action: 'save', requestId: randomUUID(), previewHash, expiresAt })
  expect(await saved.json()).toMatchObject({ historicalRowsChanged: 0, replayed: false })
  const variants = ['TransferOnly 123', 'VENDOR*ONLINE 456']
  await withMapper([file(description, ...variants)], async page => {
    await page.getByText('First Vendor', { exact: true }).nth(1).waitFor()
    await page.getByLabel(/, row 1$/).selectOption(oak)
    const ready = page.waitForResponse('**/api/transactions/import')
    await page.getByRole('button', { name: 'Import 3 new transactions' }).click()
    const response = await ready
    expect((await response.json()).data).toMatchObject({ imported: 3 })
  })
  const stored = await db.transaction.findMany({ where: { accountId } })
  expect(stored.find(r => r.description === description)).toMatchObject({
    projectId: oak, category: 'Supplies', payeeId: p2.id,
  })
  for (const memo of variants) {
    expect(stored.find(r => r.description === memo)).toMatchObject({
      category: null, categoryId: null, payeeId: p1.id,
    })
  }
})
