import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  workspaceFindFirst: vi.fn(),
  vendorFindFirst: vi.fn(),
  jobFindFirst: vi.fn(),
  maintenanceRequestFindFirst: vi.fn(),
  workOrderCreate: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    workspace: { findFirst: mocks.workspaceFindFirst },
    vendor: { findFirst: mocks.vendorFindFirst },
    job: { findFirst: mocks.jobFindFirst },
    maintenanceRequest: { findFirst: mocks.maintenanceRequestFindFirst },
    workOrder: { create: mocks.workOrderCreate },
  },
}))

import { POST } from './route'

function post(body: unknown) {
  return POST(
    new Request('http://localhost/api/projects/proj-1/work-orders', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: 'proj-1' }) },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'owner-1', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.workspaceFindFirst.mockResolvedValue({ id: 'proj-1', userId: 'owner-1' })
  mocks.vendorFindFirst.mockResolvedValue({ id: 'vendor-1', userId: 'owner-1' })
  mocks.jobFindFirst.mockResolvedValue({ id: 'job-1' })
  mocks.maintenanceRequestFindFirst.mockResolvedValue({ id: 'mr-1' })
  mocks.workOrderCreate.mockResolvedValue({ id: 'wo-1', title: 'Fix the leaking sink' })
})

describe('POST /api/projects/[id]/work-orders ownership checks', () => {
  it('returns 404 for a foreign vendorId and creates no work order', async () => {
    mocks.vendorFindFirst.mockResolvedValue(null)
    const res = await post({ title: 'Fix the leaking sink', vendorId: 'foreign-vendor' })
    expect(res.status).toBe(404)
    expect(mocks.vendorFindFirst.mock.calls[0][0].where).toEqual({ id: 'foreign-vendor', userId: 'owner-1' })
    expect(mocks.workOrderCreate).not.toHaveBeenCalled()
  })

  it('returns 404 for a foreign jobId and creates no work order', async () => {
    mocks.jobFindFirst.mockResolvedValue(null)
    const res = await post({ title: 'Fix the leaking sink', jobId: 'foreign-job' })
    expect(res.status).toBe(404)
    expect(mocks.jobFindFirst.mock.calls[0][0].where).toEqual({
      id: 'foreign-job',
      clientProfile: { workspace: { id: 'proj-1', userId: 'owner-1' } },
    })
    expect(mocks.workOrderCreate).not.toHaveBeenCalled()
  })

  it('returns 404 for a foreign maintenanceRequestId and creates no work order', async () => {
    mocks.maintenanceRequestFindFirst.mockResolvedValue(null)
    const res = await post({ title: 'Fix the leaking sink', maintenanceRequestId: 'foreign-mr' })
    expect(res.status).toBe(404)
    expect(mocks.maintenanceRequestFindFirst.mock.calls[0][0].where).toEqual({
      id: 'foreign-mr',
      unit: { propertyProfile: { workspace: { id: 'proj-1', userId: 'owner-1' } } },
    })
    expect(mocks.workOrderCreate).not.toHaveBeenCalled()
  })

  it('returns 400 when both jobId and maintenanceRequestId are set and creates no work order', async () => {
    const res = await post({ title: 'Fix the leaking sink', jobId: 'job-1', maintenanceRequestId: 'mr-1' })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('Provide either jobId or maintenanceRequestId, not both.')
    expect(mocks.workOrderCreate).not.toHaveBeenCalled()
  })

  it('creates a work order with valid owned vendorId and jobId', async () => {
    const res = await post({ title: 'Fix the leaking sink', vendorId: 'vendor-1', jobId: 'job-1' })
    expect(res.status).toBe(201)
    expect(mocks.workOrderCreate).toHaveBeenCalledTimes(1)
    expect(mocks.workOrderCreate.mock.calls[0][0].data).toMatchObject({
      vendorId: 'vendor-1',
      jobId: 'job-1',
      maintenanceRequestId: null,
      status: 'ASSIGNED',
    })
  })

  it('creates a work order with valid owned vendorId and maintenanceRequestId', async () => {
    const res = await post({ title: 'Fix the leaking sink', vendorId: 'vendor-1', maintenanceRequestId: 'mr-1' })
    expect(res.status).toBe(201)
    expect(mocks.workOrderCreate).toHaveBeenCalledTimes(1)
    expect(mocks.workOrderCreate.mock.calls[0][0].data).toMatchObject({
      vendorId: 'vendor-1',
      jobId: null,
      maintenanceRequestId: 'mr-1',
      status: 'ASSIGNED',
    })
  })

  it('creates a workspace-level work order when neither jobId nor maintenanceRequestId is set', async () => {
    const res = await post({ title: 'Fix the leaking sink' })
    expect(res.status).toBe(201)
    expect(mocks.jobFindFirst).not.toHaveBeenCalled()
    expect(mocks.maintenanceRequestFindFirst).not.toHaveBeenCalled()
    expect(mocks.workOrderCreate).toHaveBeenCalledTimes(1)
    expect(mocks.workOrderCreate.mock.calls[0][0].data).toMatchObject({
      vendorId: null,
      jobId: null,
      maintenanceRequestId: null,
      status: 'OPEN',
    })
  })
})
