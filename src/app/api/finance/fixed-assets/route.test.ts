import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  listFixedAssets: vi.fn(), createFixedAsset: vi.fn(), getFixedAsset: vi.fn(),
  updateFixedAsset: vi.fn(), deleteFixedAsset: vi.fn(), previewDepreciationSchedule: vi.fn(),
  promoteLinesToFixedAsset: vi.fn(), disposeFixedAsset: vi.fn(), convertLegacyItems: vi.fn(),
  postDepreciation: vi.fn(),
}))
vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/tax-close/proration-service', () => ({ propertyAccountingEnabled: () => true }))
vi.mock('@/lib/fixed-assets/server', () => ({ fixedAssets: mocks }))

import { GET as listGET, POST as createPOST } from './route'
import { GET as getGET, PATCH as patchPATCH } from './[id]/route'
import { GET as scheduleGET } from './[id]/schedule/route'
import { POST as disposePOST } from './[id]/dispose/route'
import { POST as promotePOST } from './promote/route'
import { POST as convertPOST } from './convert/route'

const asset = { id: 'asset-1', workspaceId: 'proj-1', name: 'Boiler' }
const has = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key)

function attendedRequest(url: string, body?: unknown) {
  return new Request(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { cookie: 'clerk-session=abc', origin: 'https://backoffice.cv', 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}
const withId = (handler: (req: Request, route?: { params: Promise<Record<string, string>> }) => Promise<Response>, req: Request, id = 'asset-1') =>
  handler(req, { params: Promise.resolve({ id }) })

const createBody = { name: 'Boiler', assetClass: 'OFFICE_EQUIPMENT', placedInServiceDate: '2025-01-15', costBasisCents: 100_000 }
const promoteBody = (assetExtra: object = {}) => ({
  lines: [{ transactionId: 'tx-1' }], capitalPurchaseCategoryId: 'cat-1',
  asset: { name: 'Boiler', assetClass: 'OFFICE_EQUIPMENT', ...assetExtra },
})
const convertBody = (extra: object = {}) => ({ asOfDate: '2025-01-01', landCents: 0, ...extra })

describe('fixed-assets assignment aliasing', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.auth.mockResolvedValue({ userId: 'owner', sessionId: 'sess_1' })
    mocks.listFixedAssets.mockResolvedValue([asset])
    mocks.createFixedAsset.mockResolvedValue(asset)
    mocks.getFixedAsset.mockResolvedValue({ ...asset, sources: [], depreciationEntries: [] })
    mocks.updateFixedAsset.mockResolvedValue(asset)
    mocks.previewDepreciationSchedule.mockResolvedValue({ asset, schedule: { rows: [] }, midQuarter: {} })
    mocks.promoteLinesToFixedAsset.mockResolvedValue({ asset, sources: [], totalCostCents: 1000 })
    mocks.disposeFixedAsset.mockResolvedValue({ asset, disposal: {}, finalEntries: [], postedDepreciationCents: 0 })
    mocks.convertLegacyItems.mockResolvedValue({
      workspaceId: 'proj-1', asOfDate: '2025-01-01', legacy: {}, convertedNBVCents: 0,
      nbvMatches: true, explanation: null, assets: [asset],
    })
  })

  it.each([
    ['projectId', '?projectId=proj-9', 'proj-9'],
    ['legacy workspaceId', '?workspaceId=proj-9', 'proj-9'],
    ['both equal', '?projectId=proj-9&workspaceId=proj-9', 'proj-9'],
  ])('GET list accepts %s filter', async (_label, query, expected) => {
    const response = await listGET(attendedRequest(`https://backoffice.cv/api/finance/fixed-assets${query}`))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(mocks.listFixedAssets).toHaveBeenCalledWith('owner', expected)
    expect((await response.json()).data[0]).toMatchObject({ workspaceId: 'proj-1', projectId: 'proj-1' })
  })

  it('GET list without filter stays unfiltered', async () => {
    const response = await listGET(attendedRequest('https://backoffice.cv/api/finance/fixed-assets'))
    expect(response.status).toBe(200)
    expect(mocks.listFixedAssets).toHaveBeenCalledWith('owner', undefined)
  })

  it.each([
    ['conflicting spellings', '?projectId=a&workspaceId=b', 'Conflicting assignment fields.'],
    ['repeated projectId', '?projectId=a&projectId=a', 'Conflicting assignment fields.'],
    ['empty projectId', '?projectId=', 'Invalid project filter.'],
  ])('GET list rejects %s', async (_label, query, message) => {
    const response = await listGET(attendedRequest(`https://backoffice.cv/api/finance/fixed-assets${query}`))
    expect(response.status).toBe(400)
    expect((await response.json()).error).toBe(message)
    expect(mocks.listFixedAssets).not.toHaveBeenCalled()
  })

  it.each([
    ['projectId only', { projectId: 'proj-9' }, 'proj-9'],
    ['legacy workspaceId only', { workspaceId: 'proj-9' }, 'proj-9'],
    ['both equal', { projectId: 'proj-9', workspaceId: 'proj-9' }, 'proj-9'],
    ['explicit projectId null', { projectId: null }, null],
    ['explicit legacy workspaceId null', { workspaceId: null }, null],
  ])('POST create maps %s to the legacy workspaceId service field', async (_label, extra, expected) => {
    const response = await createPOST(attendedRequest('https://backoffice.cv/api/finance/fixed-assets', { ...createBody, ...extra }))
    expect(response.status).toBe(201)
    const arg = mocks.createFixedAsset.mock.calls[0][1]
    expect(arg.workspaceId).toBe(expected)
    expect(has(arg, 'workspaceId')).toBe(true)
    expect(has(arg, 'projectId')).toBe(false)
    expect((await response.json()).data).toMatchObject({ workspaceId: 'proj-1', projectId: 'proj-1' })
  })

  it('POST create preserves omission (no workspaceId key)', async () => {
    const response = await createPOST(attendedRequest('https://backoffice.cv/api/finance/fixed-assets', createBody))
    expect(response.status).toBe(201)
    const arg = mocks.createFixedAsset.mock.calls[0][1]
    expect(has(arg, 'workspaceId')).toBe(false)
    expect(has(arg, 'projectId')).toBe(false)
  })

  it('POST create rejects conflicting projectId/workspaceId', async () => {
    const response = await createPOST(attendedRequest('https://backoffice.cv/api/finance/fixed-assets', { ...createBody, projectId: 'a', workspaceId: 'b' }))
    expect(response.status).toBe(400)
    expect((await response.json()).error).toContain('Conflicting assignment fields.')
    expect(mocks.createFixedAsset).not.toHaveBeenCalled()
  })

  it.each([
    ['projectId', { projectId: 'proj-9' }, 'proj-9'],
    ['legacy workspaceId', { workspaceId: 'proj-9' }, 'proj-9'],
    ['both equal', { projectId: 'proj-9', workspaceId: 'proj-9' }, 'proj-9'],
    ['explicit projectId null', { projectId: null }, null],
  ])('PATCH maps %s', async (_label, body, expected) => {
    const response = await withId(patchPATCH, attendedRequest('https://backoffice.cv/api/finance/fixed-assets/asset-1', body))
    expect(response.status).toBe(200)
    const arg = mocks.updateFixedAsset.mock.calls[0][2]
    expect(arg.workspaceId).toBe(expected)
    expect(has(arg, 'workspaceId')).toBe(true)
    expect((await response.json()).data).toMatchObject({ workspaceId: 'proj-1', projectId: 'proj-1' })
  })

  it('PATCH preserves omission and rejects conflicts', async () => {
    const omitted = await withId(patchPATCH, attendedRequest('https://backoffice.cv/api/finance/fixed-assets/asset-1', {}))
    expect(omitted.status).toBe(200)
    expect(has(mocks.updateFixedAsset.mock.calls[0][2], 'workspaceId')).toBe(false)

    const conflict = await withId(patchPATCH, attendedRequest('https://backoffice.cv/api/finance/fixed-assets/asset-1', { projectId: 'a', workspaceId: 'b' }))
    expect(conflict.status).toBe(400)
    expect(mocks.updateFixedAsset).toHaveBeenCalledTimes(1)
  })

  it('GET one returns both spellings', async () => {
    const response = await withId(getGET, attendedRequest('https://backoffice.cv/api/finance/fixed-assets/asset-1'))
    expect(response.status).toBe(200)
    const data = (await response.json()).data
    expect(data).toMatchObject({ workspaceId: 'proj-1', projectId: 'proj-1', sources: [], depreciationEntries: [] })
  })

  it.each([
    ['nested projectId', { projectId: 'proj-9' }, 'proj-9'],
    ['nested legacy workspaceId', { workspaceId: 'proj-9' }, 'proj-9'],
    ['nested both equal', { projectId: 'proj-9', workspaceId: 'proj-9' }, 'proj-9'],
    ['nested explicit projectId null', { projectId: null }, null],
  ])('POST promote maps %s inside asset', async (_label, assetExtra, expected) => {
    const response = await promotePOST(attendedRequest('https://backoffice.cv/api/finance/fixed-assets/promote', promoteBody(assetExtra)))
    expect(response.status).toBe(201)
    const argAsset = mocks.promoteLinesToFixedAsset.mock.calls[0][1].asset
    expect(argAsset.workspaceId).toBe(expected)
    expect(has(argAsset, 'workspaceId')).toBe(true)
    expect(has(argAsset, 'projectId')).toBe(false)
    expect((await response.json()).data.asset).toMatchObject({ workspaceId: 'proj-1', projectId: 'proj-1' })
  })

  it('POST promote preserves nested omission and rejects nested conflicts', async () => {
    const omitted = await promotePOST(attendedRequest('https://backoffice.cv/api/finance/fixed-assets/promote', promoteBody()))
    expect(omitted.status).toBe(201)
    expect(has(mocks.promoteLinesToFixedAsset.mock.calls[0][1].asset, 'workspaceId')).toBe(false)

    const conflict = await promotePOST(attendedRequest('https://backoffice.cv/api/finance/fixed-assets/promote', promoteBody({ projectId: 'a', workspaceId: 'b' })))
    expect(conflict.status).toBe(400)
    expect(mocks.promoteLinesToFixedAsset).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['projectId only', { projectId: 'proj-9' }, 'proj-9'],
    ['legacy workspaceId only', { workspaceId: 'proj-9' }, 'proj-9'],
    ['both equal', { projectId: 'proj-9', workspaceId: 'proj-9' }, 'proj-9'],
    ['explicit projectId null', { projectId: null }, null],
  ])('POST convert maps %s', async (_label, extra, expected) => {
    const response = await convertPOST(attendedRequest('https://backoffice.cv/api/finance/fixed-assets/convert', convertBody(extra)))
    expect(response.status).toBe(201)
    const arg = mocks.convertLegacyItems.mock.calls[0][1]
    expect(arg.workspaceId).toBe(expected)
    expect(has(arg, 'projectId')).toBe(false)
    const data = (await response.json()).data
    expect(data).toMatchObject({ workspaceId: 'proj-1', projectId: 'proj-1' })
    expect(data.assets[0]).toMatchObject({ workspaceId: 'proj-1', projectId: 'proj-1' })
  })

  it('POST convert rejects omission (workspaceId is required) and conflicts', async () => {
    const omitted = await convertPOST(attendedRequest('https://backoffice.cv/api/finance/fixed-assets/convert', convertBody()))
    expect(omitted.status).toBe(400)
    const conflict = await convertPOST(attendedRequest('https://backoffice.cv/api/finance/fixed-assets/convert', convertBody({ projectId: 'a', workspaceId: 'b' })))
    expect(conflict.status).toBe(400)
    expect((await conflict.json()).error).toContain('Conflicting assignment fields.')
    expect(mocks.convertLegacyItems).not.toHaveBeenCalled()
  })

  it('schedule and dispose return the asset with both spellings', async () => {
    const schedule = await withId(scheduleGET, attendedRequest('https://backoffice.cv/api/finance/fixed-assets/asset-1/schedule'))
    expect(schedule.status).toBe(200)
    expect((await schedule.json()).data.asset).toMatchObject({ workspaceId: 'proj-1', projectId: 'proj-1' })

    const disposed = await withId(disposePOST, attendedRequest('https://backoffice.cv/api/finance/fixed-assets/asset-1/dispose', { disposedDate: '2025-06-01', saleProceedsCents: 0 }))
    expect(disposed.status).toBe(200)
    expect((await disposed.json()).data.asset).toMatchObject({ workspaceId: 'proj-1', projectId: 'proj-1' })
  })
})
