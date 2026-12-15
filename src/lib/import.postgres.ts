import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { buildDuplicateHash } from './dedup'
import { prisma as db } from './prisma'
import { POST as preview } from '@/app/api/upload/route'
import { POST as commit } from '@/app/api/transactions/import/route'

vi.mock('./prisma', async () => {
  const { PrismaClient } = await import('@/generated/prisma/client')
  const { PrismaPg } = await import('@prisma/adapter-pg')
  return { prisma: new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.SPLITS_TEST_DATABASE_URL }) }) }
})
vi.mock('@clerk/nextjs/server', () => ({ auth: () => ({ userId }) }))
vi.mock('@/lib/background-jobs', () => ({ enqueueJob: vi.fn() }))
let userId: string, accountId: string, oak: string, pine: string
const mapping = { dateCol: 'Date', descCol: 'Description', amountCol: 'Amount', amountSign: 'normal' }
const date = '2026-12-10', description = 'Cleaning', amount = -60
const file = (...memos: string[]) => ({ filename: 'export.csv', csvText: 'Date,Description,Amount\n' +
  memos.map(memo => `${date},${memo},${amount}`).join('\n') })
const request = (files: unknown[]) => new Request('http://localhost/', { method: 'POST', body: JSON.stringify({ accountId, files, mapping }) })
const read = async (...memos: string[]) => (await (await preview(request([file(...memos)]))).json()).data
const write = (rows: unknown[]) => commit(request([{ filename: 'export.csv', rows }]))
beforeEach(async () => {
  userId = randomUUID()
  await db.userPreference.create({ data: { userId, businessType: 'property' } })
  const bank = await db.institutionSchema.create({ data: { name: userId, csvMapping: {}, country: 'US' } })
  accountId = (await db.account.create({ data: { name: 'Checking', userId, type: 'CHECKING', institutionSchemaId: bank.id } })).id
  ;[oak, pine] = await Promise.all(['Oak', 'Pine'].map(async name => (await db.workspace.create({
    data: { userId, name, slug: name, type: 'PROPERTY' },
  })).id))
  await db.categorizationRule.create({ data: { userId, name: 'Cleaning', categoryName: 'Fee', workspaceId: pine,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Cleaning' }] } } })
})
afterAll(() => db.$disconnect())

it('skips a rule assignment that is unavailable for personal mode and warns instead of rejecting the import', async () => {
  userId = randomUUID()
  await db.userPreference.create({ data: { userId, businessType: 'personal' } })
  const bank = await db.institutionSchema.create({ data: { name: userId, csvMapping: {}, country: 'US' } })
  accountId = (await db.account.create({ data: { name: 'Personal Checking', userId, type: 'CHECKING', institutionSchemaId: bank.id } })).id
  const legacyProperty = await db.workspace.create({ data: { userId, name: 'Talco', slug: 'talco', type: 'PROPERTY' } })
  await db.categorizationRule.create({ data: { userId, name: 'Cleaning legacy', categoryName: 'Fee', workspaceId: legacyProperty.id,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Cleaning' }] } } })
  const res = await preview(request([file('Cleaning')]))
  const { data: rows, meta } = await res.json()
  expect(meta).toMatchObject({ businessType: 'personal', skippedAssignmentRuleCount: 1 })
  expect(rows[0].suggestedProjectId).toBeNull()

  const saved = await (await write(rows)).json()
  expect(saved.error).toBeNull()
  expect(saved.data).toMatchObject({ imported: 1, skippedAssignmentRuleCount: 1 })
  const stored = await db.transaction.findFirstOrThrow({ where: { accountId } })
  expect(stored.workspaceId).toBeNull()
})

it('serializes competing imports; a moved and edited duplicate keeps the original assignment', async () => {
  const rows = await read(description, description)
  const attempts = await Promise.all([write(rows), write(rows)])
  expect(await Promise.all(attempts.map(async r => (await r.json()).data.imported))).toEqual(expect.arrayContaining([0, 2]))
  expect(await db.importBatch.count({ where: { accountId } })).toBe(1)
  await db.transaction.updateMany({ where: { accountId }, data: { date: new Date('2024-01-01'), description: 'Edited' } })
  expect((await read(description, description)).every((r: { isDuplicate: boolean }) => r.isDuplicate)).toBe(true)
  expect((await (await write(rows.map((r: object) => ({ ...r, projectId: oak })))).json()).data.imported).toBe(0)
  expect(await db.transaction.count({ where: { accountId, workspaceId: pine } })).toBe(2)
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
  await write(await read(description))
  const files = [file(description, description, description, 'Cleaning 2', 'Cleaning 3', 'Other'),
    file(description, description, 'Cleaning 4', 'Another')]
  const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import {createRoot} from 'react-dom/client'
      import {ColumnMapper} from '@/components/upload/column-mapper'
      import {useUploadStore} from '@/stores/upload-store'
      const store = useUploadStore.getState()
      store.setAccountId(${JSON.stringify(accountId)})
      store.addFiles(${JSON.stringify(files)}.map(f => ({...f, headers:['Date','Description','Amount'], source:'csv'})))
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
    await page.addScriptTag({ content: js.outputFiles[0].text })
    expect(errors).toEqual([])
    await page.getByLabel(/File default/).first().selectOption(oak)
    await page.getByLabel(/File default/).last().selectOption(pine)
    await page.getByLabel('Include possible repeat, row 3').check()
    expect(await page.getByLabel('Include possible repeat, row 8').count()).toBe(0)
    await page.getByLabel(/, row 4$/).selectOption('')
    await page.getByLabel(/, row 5$/).selectOption(oak)
    const ready = page.waitForResponse('**/api/transactions/import')
    await page.getByRole('button', { name: 'Import 6 new transactions' }).click()
    expect((await (await ready).json()).data).toMatchObject({ imported: 6, duplicates: 3, excluded: 1 })
    const rows = await db.transaction.findMany({ where: { accountId } })
    expect(rows).toHaveLength(7)
    expect(rows.find(r => r.description === 'Cleaning 2')?.workspaceId).toBeNull()
    expect(rows.find(r => r.description === 'Cleaning 3')?.workspaceId).toBe(oak)
    expect(rows.find(r => r.description === 'Other')?.workspaceId).toBe(oak)
    expect(rows.find(r => r.description === 'Another')?.workspaceId).toBe(pine)
    expect(rows.filter(r => r.description === description).map(r => r.duplicateHash).sort()).toEqual(
      [0, 1].map(occurrence => buildDuplicateHash({ date, amount, description, accountId, occurrence })).sort())
    const again = await read(description, description, description)
    expect(again.map((r: { isDuplicate: boolean }) => r.isDuplicate)).toEqual([true, true, false])
    expect(again[2].overlapWarning).toBe(true)
    expect((await (await write(again.map((r: object) => ({ ...r, skip: true })))).json()).data.imported).toBe(0)
  } finally { await browser.close() }
})
