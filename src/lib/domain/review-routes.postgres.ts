import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { db, rental } from './postgres-fixture'
import { GET as list, POST as start } from '@/app/api/reviews/route'
import { GET as detail } from '@/app/api/reviews/[id]/route'
import { GET as choices, PATCH as assign } from '@/app/api/transactions/[id]/route'
import { POST as upload } from '@/app/api/upload/route'
import { POST as save } from '@/app/api/transactions/import/route'
import { PATCH as patchItem } from '@/app/api/reviews/[id]/items/route'

const session = vi.hoisted(() => ({ userId: '', sessionClaims: { metadata: { role: 'owner' } } }))
vi.mock('@clerk/nextjs/server', () => ({ auth: () => session }))
vi.mock('@/lib/prisma', async () => ({ prisma: (await import('./postgres-fixture')).db }))
vi.mock('@/lib/background-jobs', () => ({ enqueueJob: vi.fn() }))
afterAll(() => db.$disconnect())
afterEach(() => vi.unstubAllEnvs())
const request = (body?: object, query = '') => new Request('http://localhost/' + query, {
  method: body ? 'POST' : 'GET', body: JSON.stringify(body),
})

it('gates review requests, preserves owner checks, and confirms a legacy alias only against live facts', async () => {
  const { userId, row, reviewId, scope, project } = await rental()
  vi.stubEnv('REVIEW_PILOT_ENABLED', '0')
  expect((await list(request())).status).toBe(401)
  session.userId = userId
  const params = { params: Promise.resolve({ id: row.id }) }
  const read = () => choices(request(undefined, `?reviewId=${reviewId}`), params)
  expect((await read()).status).toBe(404)
  expect((await start(request(scope))).status).toBe(404)
  expect((await choices(request(), params)).status).toBe(200)
  vi.stubEnv('REVIEW_PILOT_ENABLED', '1')
  session.sessionClaims.metadata.role = 'tenant'
  expect((await read()).status).toBe(403)
  session.sessionClaims.metadata.role = 'owner'
  const { data } = await (await read()).json()
  const input = { reviewId, previewVersion: data.choices.find((c: { projectId: string | null }) => !c.projectId).previewVersion,
    workspaceId: null, idempotencyKey: randomUUID() }
  const patch = () => assign(request(input), params)
  await db.userPreference.update({ where: { userId }, data: { businessType: null } })
  expect((await patch()).status).toBe(409)
  await db.userPreference.update({ where: { userId }, data: { businessType: 'property' } })
  expect((await (await patch()).json()).data.actionType).toBe('ASSIGNMENT_SET')
  expect((await patch()).status).toBe(200)
  expect(await db.reviewReceipt.count({ where: { userId } })).toBe(1)
  expect(await db.invoicePayment.count({ where: { transactionId: row.id } })).toBe(0)
  expect((await db.transaction.findUniqueOrThrow({ where: { id: row.id } })).workspaceId).toBeNull()
  const standard = (await (await read()).json()).data.choices.find((c: { projectId: string }) => c.projectId === project.id)
  await db.userPreference.update({ where: { userId }, data: { businessType: 'freelance' } })
  const stale = await assign(request({ ...input, workspaceId: project.id, previewVersion: standard.previewVersion, idempotencyKey: randomUUID() }), params)
  expect(stale.status).toBe(409)
  expect(await stale.json()).toMatchObject({ code: 'STALE_PREVIEW' })
  session.userId = randomUUID()
  expect((await read()).status).toBe(404)
})

it('discloses out-of-period rows and attaches the fresh import atomically without widening the period', async () => {
  const { userId, checking, reviewId, account } = await rental()
  session.userId = userId
  vi.stubEnv('REVIEW_PILOT_ENABLED', '1')
  const base = { accountId: checking.id, reviewId }
  const input = { ...base, mapping: { dateCol: 'Date', descCol: 'Memo', amountCol: 'Amount', amountSign: 'normal' },
    csvText: 'Date,Memo,Amount\n2026-11-30,Early,-45\n2026-12-10,New,-60' }
  expect((await upload(request({ ...input, accountId: (await account('Excluded')).id }))).status).toBe(400)
  const { data: rows, meta } = await (await upload(request(input))).json()
  expect(meta.outOfPeriodCount).toBe(1)
  const { data } = await (await save(request({ ...base, rows, filename: 'export.csv' }))).json()
  expect(data.imported).toBe(2)
  const result = await detail(request(), { params: Promise.resolve({ id: reviewId }) })
  expect((await result.json()).data).toMatchObject({ importBatchIds: data.batchIds, queue: { total: 2 } })
})

it('T07 defers a rent credit without financial writes and reveals live facts after reload', async () => {
  const { userId, reviewId, row } = await rental()
  session.userId = userId
  vi.stubEnv('REVIEW_PILOT_ENABLED', '1')
  const params = { params: Promise.resolve({ id: reviewId }) }
  const read = async () => (await (await detail(request(), params)).json()).data
  const patch = (body: object) => patchItem(new Request('http://localhost/', { method: 'PATCH', body: JSON.stringify(body) }), params)

  const first = await read()
  const credit = first.queue.exceptions[0]
  expect(credit).toMatchObject({ itemType: 'RENT_CREDIT_EXCEPTION', disposition: 'OPEN', candidate: { status: 'COMPARE' } })
  const deferred = await patch({ itemKey: credit.itemKey, itemType: credit.itemType, disposition: 'DEFERRED', version: credit.version })
  expect(deferred.status).toBe(200)
  expect((await deferred.json()).data).toMatchObject({ disposition: 'DEFERRED' })
  expect(await db.invoicePayment.count({ where: { transactionId: row.id } })).toBe(0)
  expect(await db.securityDepositEvent.count({ where: { transactionId: row.id } })).toBe(0)
  expect((await db.transaction.findUniqueOrThrow({ where: { id: row.id } })).workspaceId).not.toBeNull()
  expect((await read()).queue.exceptions[0]).toMatchObject({ disposition: 'DEFERRED' })

  // A later bank-row change invalidates the deferred facts and reopens the item.
  await db.transaction.update({ where: { id: row.id }, data: { notes: 'Bank corrected memo' } })
  expect((await read()).queue.exceptions[0]).toMatchObject({ disposition: 'OPEN', itemType: 'RENT_CREDIT_EXCEPTION' })
  const stale = await patch({ itemKey: credit.itemKey, itemType: credit.itemType, disposition: 'DISMISSED', version: credit.version })
  expect(stale.status).toBe(409)
})
