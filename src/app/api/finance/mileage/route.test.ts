import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  listMileageTrips: vi.fn(), createMileageTrip: vi.fn(), updateMileageTrip: vi.fn(),
  deleteMileageTrip: vi.fn(), getMileageSummary: vi.fn(),
}))
vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/tax-close/proration-service', () => ({ propertyAccountingEnabled: () => true }))
vi.mock('@/lib/mileage/server', () => ({ mileage: mocks }))

import { GET as listGET, POST as createPOST } from './route'
import { PATCH as patchPATCH } from './[id]/route'
import { GET as summaryGET } from './summary/route'
import { GET as exportGET } from './export/route'

const trip = {
  id: 't1', workspaceId: 'proj-1', date: '2025-06-15', createdAt: '2025-06-15T00:00:00.000Z',
  origin: 'Office', destination: 'Site', purpose: 'Visit', vehicleLabel: 'Van', miles: '10.00',
  milesHundredths: 1000, roundTrip: false, recordedAs: 'CONTEMPORANEOUS', provenance: 'APP', notes: null,
}
const has = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key)
const req = (url: string, body?: unknown) => new Request(url, {
  method: body === undefined ? 'GET' : 'POST',
  headers: body === undefined ? undefined : { 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
})
const withId = (handler: (r: Request, route?: { params: Promise<Record<string, string>> }) => Promise<Response>, r: Request) =>
  handler(r, { params: Promise.resolve({ id: 't1' }) })

const createBody = { date: '2025-06-15', origin: 'Office', destination: 'Site', purpose: 'Visit', miles: '10.00', vehicleLabel: 'Van' }

describe('mileage assignment aliasing', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.auth.mockResolvedValue({ userId: 'owner', sessionId: 'sess_1' })
    mocks.listMileageTrips.mockResolvedValue([trip])
    mocks.createMileageTrip.mockResolvedValue(trip)
    mocks.updateMileageTrip.mockResolvedValue(trip)
    mocks.getMileageSummary.mockResolvedValue({
      totalCents: 100, tripCount: 1,
      periods: [{ workspaceId: 'proj-1', rateFrom: '2025-01-01', rateTo: '2025-12-31', rateTenthCents: 700, effectiveMilesHundredths: 1000, deductionCents: 100, tripCount: 1 }],
    })
  })

  it.each([
    ['projectId', '?projectId=proj-9', 'proj-9'],
    ['legacy workspaceId', '?workspaceId=proj-9', 'proj-9'],
    ['both equal', '?projectId=proj-9&workspaceId=proj-9', 'proj-9'],
  ])('GET list accepts %s filter and preserves year/vehicleLabel', async (_label, query, expected) => {
    const response = await listGET(req(`https://backoffice.cv/api/finance/mileage${query}&year=2025&vehicleLabel=Van`))
    expect(response.status).toBe(200)
    expect(mocks.listMileageTrips).toHaveBeenCalledWith('owner', { workspaceId: expected, year: 2025, vehicleLabel: 'Van' })
    expect((await response.json()).data[0]).toMatchObject({ workspaceId: 'proj-1', projectId: 'proj-1' })
  })

  it('GET list rejects conflicting/repeated filters and invalid years without calling the service', async () => {
    const conflict = await listGET(req('https://backoffice.cv/api/finance/mileage?projectId=a&workspaceId=b'))
    expect(conflict.status).toBe(400)
    expect((await conflict.json()).error).toBe('Conflicting assignment fields.')

    const repeated = await listGET(req('https://backoffice.cv/api/finance/mileage?projectId=a&projectId=a'))
    expect(repeated.status).toBe(400)

    const badYear = await listGET(req('https://backoffice.cv/api/finance/mileage?year=abc'))
    expect(badYear.status).toBe(400)
    expect((await badYear.json()).error).toBe('year must be a four-digit year.')
    expect(mocks.listMileageTrips).not.toHaveBeenCalled()
  })

  it.each([
    ['projectId only', { projectId: 'proj-9' }, 'proj-9'],
    ['legacy workspaceId only', { workspaceId: 'proj-9' }, 'proj-9'],
    ['both equal', { projectId: 'proj-9', workspaceId: 'proj-9' }, 'proj-9'],
    ['explicit projectId null', { projectId: null }, null],
    ['explicit legacy workspaceId null', { workspaceId: null }, null],
  ])('POST create maps %s to the legacy workspaceId service field', async (_label, extra, expected) => {
    const response = await createPOST(req('https://backoffice.cv/api/finance/mileage', { ...createBody, ...extra }))
    expect(response.status).toBe(201)
    const arg = mocks.createMileageTrip.mock.calls[0][1]
    expect(arg.workspaceId).toBe(expected)
    expect(has(arg, 'workspaceId')).toBe(true)
    expect(has(arg, 'projectId')).toBe(false)
    expect((await response.json()).data).toMatchObject({ workspaceId: 'proj-1', projectId: 'proj-1' })
  })

  it('POST create preserves omission and rejects conflicts', async () => {
    const omitted = await createPOST(req('https://backoffice.cv/api/finance/mileage', createBody))
    expect(omitted.status).toBe(201)
    const arg = mocks.createMileageTrip.mock.calls[0][1]
    expect(has(arg, 'workspaceId')).toBe(false)
    expect(has(arg, 'projectId')).toBe(false)

    const conflict = await createPOST(req('https://backoffice.cv/api/finance/mileage', { ...createBody, projectId: 'a', workspaceId: 'b' }))
    expect(conflict.status).toBe(400)
    expect((await conflict.json()).error).toContain('Conflicting assignment fields.')
    expect(mocks.createMileageTrip).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['projectId', { projectId: 'proj-9' }, 'proj-9'],
    ['legacy workspaceId', { workspaceId: 'proj-9' }, 'proj-9'],
    ['both equal', { projectId: 'proj-9', workspaceId: 'proj-9' }, 'proj-9'],
    ['explicit projectId null', { projectId: null }, null],
  ])('PATCH maps %s', async (_label, body, expected) => {
    const response = await withId(patchPATCH, req('https://backoffice.cv/api/finance/mileage/t1', body))
    expect(response.status).toBe(200)
    const arg = mocks.updateMileageTrip.mock.calls[0][2]
    expect(arg.workspaceId).toBe(expected)
    expect(has(arg, 'workspaceId')).toBe(true)
    expect((await response.json()).data).toMatchObject({ workspaceId: 'proj-1', projectId: 'proj-1' })
  })

  it('PATCH preserves omission and rejects conflicts', async () => {
    const omitted = await withId(patchPATCH, req('https://backoffice.cv/api/finance/mileage/t1', {}))
    expect(omitted.status).toBe(200)
    expect(has(mocks.updateMileageTrip.mock.calls[0][2], 'workspaceId')).toBe(false)

    const conflict = await withId(patchPATCH, req('https://backoffice.cv/api/finance/mileage/t1', { projectId: 'a', workspaceId: 'b' }))
    expect(conflict.status).toBe(400)
    expect(mocks.updateMileageTrip).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['projectId', '?projectId=proj-9&year=2025', 'proj-9'],
    ['legacy workspaceId', '?workspaceId=proj-9&year=2025', 'proj-9'],
    ['both equal', '?projectId=proj-9&workspaceId=proj-9&year=2025', 'proj-9'],
  ])('GET summary accepts %s filter and dual-spells period buckets', async (_label, query, expected) => {
    const response = await summaryGET(req(`https://backoffice.cv/api/finance/mileage/summary${query}`))
    expect(response.status).toBe(200)
    expect(mocks.getMileageSummary).toHaveBeenCalledWith('owner', { year: 2025, workspaceId: expected })
    const data = (await response.json()).data
    expect(data.periods[0]).toMatchObject({ workspaceId: 'proj-1', projectId: 'proj-1' })
  })

  it('GET summary rejects conflicts and invalid years without calling the service', async () => {
    const conflict = await summaryGET(req('https://backoffice.cv/api/finance/mileage/summary?projectId=a&workspaceId=b'))
    expect(conflict.status).toBe(400)
    expect((await conflict.json()).error).toBe('Conflicting assignment fields.')

    const badYear = await summaryGET(req('https://backoffice.cv/api/finance/mileage/summary?year=1800'))
    expect(badYear.status).toBe(400)
    expect((await badYear.json()).error).toBe('year must be a four-digit year.')
    expect(mocks.getMileageSummary).not.toHaveBeenCalled()
  })

  it('GET export filters by projectId and preserves CSV headers', async () => {
    const response = await exportGET(req('https://backoffice.cv/api/finance/mileage/export?projectId=proj-1&year=2025&vehicleLabel=Van'))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8')
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="mileage-2025.csv"')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(mocks.listMileageTrips).toHaveBeenCalledWith('owner', { year: 2025, workspaceId: 'proj-1', vehicleLabel: 'Van' })
    const lines = (await response.text()).trimEnd().split('\n')
    expect(lines[0]).toBe('date,entered_at,workspace_id,origin,destination,purpose,vehicle_label,miles_one_way,round_trip,recorded_as,provenance,notes,deduction_cents')
    expect(lines[1]).toContain(',proj-1,')
    expect(lines[1]).toContain('Office')
  })

  it.each([
    ['legacy workspaceId', '?workspaceId=proj-1', 'proj-1'],
    ['both equal', '?projectId=proj-1&workspaceId=proj-1', 'proj-1'],
  ])('GET export also filters by %s', async (_label, query, expected) => {
    const response = await exportGET(req(`https://backoffice.cv/api/finance/mileage/export${query}`))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="mileage-all.csv"')
    expect(mocks.listMileageTrips).toHaveBeenCalledWith('owner', { year: undefined, workspaceId: expected, vehicleLabel: undefined })
    expect(await response.text()).toContain(',proj-1,')
  })

  it('GET export rejects conflicting filters with JSON (no CSV, no service call) and keeps the year check', async () => {
    const conflict = await exportGET(req('https://backoffice.cv/api/finance/mileage/export?projectId=a&workspaceId=b'))
    expect(conflict.status).toBe(400)
    expect(conflict.headers.get('content-type')).toContain('application/json')
    expect((await conflict.json()).error).toBe('Conflicting assignment fields.')

    const badYear = await exportGET(req('https://backoffice.cv/api/finance/mileage/export?year=abc'))
    expect(badYear.status).toBe(400)
    expect((await badYear.json()).error).toBe('year must be a four-digit year.')
    expect(mocks.listMileageTrips).not.toHaveBeenCalled()
  })
})
