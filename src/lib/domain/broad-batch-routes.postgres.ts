import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { db, owner } from './postgres-fixture'
import { GET as choices, POST as preview } from '@/app/api/reviews/[id]/assignment-batch/preview/route'
import { POST as commit } from '@/app/api/reviews/[id]/assignment-batch/commit/route'
import { GET as detail } from '@/app/api/reviews/[id]/route'

const session = vi.hoisted(() => ({ userId: '', sessionClaims: { metadata: { role: 'owner' } } }))
vi.mock('@clerk/nextjs/server', () => ({ auth: () => session }))
vi.mock('@/lib/prisma', async () => ({ prisma: (await import('./postgres-fixture')).db }))
vi.mock('@/lib/background-jobs', () => ({ enqueueJob: vi.fn() }))
afterAll(() => db.$disconnect())
afterEach(() => vi.unstubAllEnvs())
const request = (body?: object) => new Request('http://localhost/', {
  method: body ? 'POST' : 'GET', body: JSON.stringify(body),
})

it('gates assignment-batch routes behind the broad-batch flag and commits once through the route', async () => {
  const { userId, base, reviewId, checking } = await owner('property')
  const oak = await db.project.create({ data: { userId, type: 'PROPERTY', name: 'Oak', slug: 'oak' } })
  const row = await db.transaction.create({ data: { ...base, accountId: checking.id, amount: -45,
    date: new Date('2026-12-02'), description: 'Supplies', duplicateHash: randomUUID() } })
  session.userId = userId
  const params = { params: Promise.resolve({ id: reviewId }) }
  vi.stubEnv('REVIEW_PILOT_ENABLED', '1')
  // Flag off: choices are available with the pilot, but this outlier row is not
  // in any undecided item, so preview 404s.
  expect((await choices(request(), params)).status).toBe(200)
  expect((await preview(request({ transactionIds: [row.id], projectId: oak.id }), params)).status).toBe(404)
  const off = await (await detail(request(), params)).json()
  expect(off.data.features).toEqual({ broadBatch: false, freelancer: false, spendingFx: false, rules: false })

  vi.stubEnv('REVIEW_BROAD_BATCH_ENABLED', '1')
  const on = await (await detail(request(), params)).json()
  expect(on.data.features).toEqual({ broadBatch: true, freelancer: false, spendingFx: false, rules: false })
  const options = await (await choices(request(), params)).json()
  expect(options.data.choices.some((c: { projectId: string }) => c.projectId === oak.id)).toBe(true)
  const p = await (await preview(request({ transactionIds: [row.id], projectId: oak.id }), params)).json()
  expect(p.data).toMatchObject({ eligibleCount: 1, targetName: 'Oak' })
  const body = { transactionIds: [row.id], projectId: oak.id, expectedVersions: p.data.expectedVersions,
    previewVersion: p.data.previewVersion, idempotencyKey: randomUUID() }
  const [a, b] = await Promise.all([commit(request(body), params), commit(request(body), params)])
  expect(a.status).toBe(200)
  const [ja, jb] = [await a.json(), await b.json()]
  expect(ja.data).toMatchObject({ actionType: 'ASSIGNMENT_BATCH_APPLY', targetIds: [row.id] })
  expect(jb.data.id).toBe(ja.data.id)
  expect((await db.transaction.findUniqueOrThrow({ where: { id: row.id } })).projectId).toBe(oak.id)

  session.sessionClaims.metadata.role = 'tenant'
  expect((await choices(request(), params)).status).toBe(403)
  session.sessionClaims.metadata.role = 'owner'
  session.userId = randomUUID()
  expect((await choices(request(), params)).status).toBe(404)
})
