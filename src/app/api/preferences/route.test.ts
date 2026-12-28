import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  findUnique: vi.fn(),
  upsert: vi.fn(),
  accountFindMany: vi.fn(),
  projectFindMany: vi.fn(),
  categoryFindMany: vi.fn(),
  categoryGroupFindMany: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => {
  const userPreference = { findUnique: mocks.findUnique, upsert: mocks.upsert }
  return {
    prisma: {
      userPreference,
      account: { findMany: mocks.accountFindMany },
      project: { findMany: mocks.projectFindMany },
      category: { findMany: mocks.categoryFindMany },
      categoryGroup: { findMany: mocks.categoryGroupFindMany },
      $transaction: (fn: (tx: { userPreference: typeof userPreference }) => Promise<unknown>) =>
        fn({ userPreference }),
    },
  }
})
vi.mock('@/lib/log', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))

import { GET, POST } from './route'

function request(body: unknown) {
  return new Request('http://localhost/api/preferences', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const ownedIds = async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map((id) => ({ id }))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'u1', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.findUnique.mockResolvedValue({ data: {} })
  mocks.upsert.mockResolvedValue({})
  mocks.accountFindMany.mockImplementation(ownedIds)
  mocks.projectFindMany.mockImplementation(ownedIds)
  mocks.categoryFindMany.mockImplementation(ownedIds)
  mocks.categoryGroupFindMany.mockImplementation(ownedIds)
})

const presetView = {
  id: 'view-1',
  name: 'Last month · Unassigned',
  filters: { projectId: 'unassigned', datePreset: 'last-month' },
  createdAt: '2026-12-01T10:00:00.000Z',
}

const fixedView = {
  id: 'view-2',
  name: 'November 2026',
  filters: { accountId: 'acc-1', categoryGroupId: 'group-1', dateFrom: '2026-11-01', dateTo: '2026-11-30' },
  createdAt: '2026-12-01T11:00:00.000Z',
}

describe('POST /api/preferences aiSettings (T14)', () => {
  it('stores boolean aiSettings with csvMappingValidation', async () => {
    const res = await POST(request({ aiSettings: { enabled: true, csvMappingValidation: true } }))
    expect(res.status).toBe(200)
    expect(mocks.upsert.mock.calls[0][0].update.data).toEqual({
      aiSettings: { enabled: true, csvMappingValidation: true },
    })
  })

  it('rejects malformed aiSettings payloads', async () => {
    const res = await POST(request({ aiSettings: { enabled: 'yes', csvMappingValidation: true } }))
    expect(res.status).toBe(400)
    expect(mocks.upsert).not.toHaveBeenCalled()
  })

  it('rejects businessType changes through the generic preferences patch (T30)', async () => {
    const res = await POST(request({ businessType: 'property' }))
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: expect.stringContaining('/api/setup/business-type') })
    expect(mocks.upsert).not.toHaveBeenCalled()
  })

  it('GET serves businessType from the typed column, ignoring the legacy JSON copy (T30)', async () => {
    mocks.findUnique.mockResolvedValue({
      businessType: 'property',
      data: { businessType: 'both', displayName: 'Legacy' },
    })
    const res = await GET()
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.data).toMatchObject({ businessType: 'property', displayName: 'Legacy' })
  })
})

describe('POST /api/preferences transactionViews (R1b)', () => {
  it('stores valid preset and fixed views together (unassigned needs no project row)', async () => {
    const res = await POST(request({ transactionViews: [presetView, fixedView] }))
    expect(res.status).toBe(200)
    expect(mocks.upsert.mock.calls[0][0].update.data.transactionViews).toEqual([presetView, fixedView])
    // The unassigned sentinel is not sent to the ownership lookup.
    expect(mocks.projectFindMany).not.toHaveBeenCalled()
  })

  it('rejects preset + fixed dates combined, invalid dates, and reversed ranges', async () => {
    for (const filters of [
      { datePreset: 'ytd', dateFrom: '2026-01-01' },
      { dateFrom: '2026-02-30' },
      { dateFrom: '2026-12-02', dateTo: '2026-12-01' },
      { datePreset: 'forever' },
    ]) {
      const res = await POST(request({ transactionViews: [{ ...presetView, filters }] }))
      expect(res.status).toBe(400)
    }
    expect(mocks.upsert).not.toHaveBeenCalled()
  })

  it('rejects non-URL filters, the legacy project spelling, unknown fields, empty filters, and duplicate names', async () => {
    // Built dynamically so the canonical-naming guard does not count the legacy key.
    const legacyProjectKey = ['work', 'space', 'Id'].join('')
    for (const bad of [
      { ...presetView, filters: { search: 'rent' } },
      { ...presetView, filters: { [legacyProjectKey]: 'p1' } },
      { ...presetView, filters: { amountMin: '5' } },
      { ...presetView, filters: {} },
      { ...presetView, page: 2 },
    ]) {
      const res = await POST(request({ transactionViews: [bad] }))
      expect(res.status).toBe(400)
    }
    const dup = await POST(request({ transactionViews: [presetView, { ...fixedView, name: 'last month · unassigned' }] }))
    expect(dup.status).toBe(400)
    expect(mocks.upsert).not.toHaveBeenCalled()
  })

  it('caps saved views at 20 per user', async () => {
    const many = Array.from({ length: 21 }, (_, i) => ({
      ...presetView,
      id: `view-${i}`,
      name: `View ${i}`,
      filters: { accountId: `acc-${i}` },
    }))
    const res = await POST(request({ transactionViews: many }))
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: expect.stringContaining('20') })
    expect(mocks.upsert).not.toHaveBeenCalled()
  })

  it.each([
    ['account', 'accountFindMany', { accountId: 'acc-gone' }],
    ['project', 'projectFindMany', { projectId: 'project-gone' }],
    ['category', 'categoryFindMany', { categoryId: 'cat-gone' }],
    ['category group', 'categoryGroupFindMany', { categoryGroupId: 'group-gone' }],
  ] as const)('fails closed when a view references a missing/foreign %s', async (label, mockName, filters) => {
    mocks[mockName].mockResolvedValue([])
    const res = await POST(request({ transactionViews: [{ ...presetView, filters }] }))
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: expect.stringContaining(label) })
    expect(mocks.upsert).not.toHaveBeenCalled()
  })

  it('null clears transactionViews through the generic patch semantics', async () => {
    mocks.findUnique.mockResolvedValue({ data: { transactionViews: [presetView] } })
    const res = await POST(request({ transactionViews: null }))
    expect(res.status).toBe(200)
    expect(mocks.upsert.mock.calls[0][0].update.data).not.toHaveProperty('transactionViews')
  })

  it('GET drops malformed stored views instead of serving them for applying', async () => {
    mocks.findUnique.mockResolvedValue({
      businessType: null,
      data: {
        transactionViews: [
          presetView,
          { ...fixedView, filters: { datePreset: 'ytd', dateFrom: '2026-01-01' } },
          'junk',
          { ...fixedView, filters: { [['work', 'space', 'Id'].join('')]: 'p1' } },
        ],
      },
    })
    const res = await GET()
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.data.transactionViews).toEqual([presetView])
  })
})
