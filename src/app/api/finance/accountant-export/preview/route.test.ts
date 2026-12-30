import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FinanceExportInputError } from '@/lib/mcp/finance-report'
import { POST } from './route'

const mocks = vi.hoisted(() => {
  class FinanceExportSnapshotError extends Error {
    constructor(message: string, readonly status: number) {
      super(message)
      this.name = 'FinanceExportSnapshotError'
    }
  }
  return {
    auth: vi.fn(), getUser: vi.fn(), previewAccountantHandoff: vi.fn(),
    FinanceExportSnapshotError,
  }
})
vi.mock('@clerk/nextjs/server', () => ({
  auth: mocks.auth,
  clerkClient: async () => ({ users: { getUser: mocks.getUser } }),
}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/finance-export-snapshots/service', () => ({
  FinanceExportSnapshotError: mocks.FinanceExportSnapshotError,
  previewAccountantHandoff: mocks.previewAccountantHandoff,
  XLSX_CONTENT_TYPE: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}))

const userId = 'user_finance_owner'
const LEGACY_PROJECT_KEY = 'work' + 'spaceId'
const scope = { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd'] }
const preview = {
  scope, rowCount: 1, previewHash: 'a'.repeat(64), scopeFingerprint: 'b'.repeat(64),
  builderVersion: 'h2b-1', nextRevision: 1,
}

function post(body: unknown) {
  return POST(new Request('https://backoffice.cv/api/finance/accountant-export/preview', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }))
}

describe('accountant handoff preview route', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.auth.mockResolvedValue({ userId })
    mocks.getUser.mockResolvedValue({ publicMetadata: {} })
    mocks.previewAccountantHandoff.mockResolvedValue(preview)
  })

  it('returns 200 { data: preview } with no-store and calls the service with the auth userId', async () => {
    const response = await post(scope)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ data: preview })
    expect(mocks.previewAccountantHandoff).toHaveBeenCalledWith(userId, scope)
  })

  it('canonicalizes the deprecated legacy project alias to projectId before calling the service', async () => {
    const response = await post({ ...scope, [LEGACY_PROJECT_KEY]: 'project-1' })
    expect(response.status).toBe(200)
    expect(mocks.previewAccountantHandoff).toHaveBeenCalledWith(userId, { ...scope, projectId: 'project-1' })
  })

  it('accepts the legacy alias when it agrees with projectId', async () => {
    const response = await post({ ...scope, projectId: 'project-1', [LEGACY_PROJECT_KEY]: 'project-1' })
    expect(response.status).toBe(200)
    expect(mocks.previewAccountantHandoff).toHaveBeenCalledWith(userId, { ...scope, projectId: 'project-1' })
  })

  it('rejects conflicting legacy alias and projectId values with 400 without calling the service', async () => {
    const response = await post({ ...scope, projectId: 'project-1', [LEGACY_PROJECT_KEY]: 'project-2' })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ data: null, error: 'Conflicting assignment fields.' })
    expect(mocks.previewAccountantHandoff).not.toHaveBeenCalled()
  })

  it('converts unassigned:true to projectId:null', async () => {
    const response = await post({ ...scope, unassigned: true })
    expect(response.status).toBe(200)
    expect(mocks.previewAccountantHandoff).toHaveBeenCalledWith(userId, { ...scope, projectId: null })
  })

  it('rejects unassigned:false with 400 without calling the service', async () => {
    const response = await post({ ...scope, unassigned: false })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ data: null, error: 'unassigned must be true when supplied.' })
    expect(mocks.previewAccountantHandoff).not.toHaveBeenCalled()
  })

  it('rejects unassigned combined with a project before calling the service', async () => {
    const response = await post({ ...scope, projectId: 'project-1', unassigned: true })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ data: null, error: 'projectId and unassigned cannot be combined.' })
    expect(mocks.previewAccountantHandoff).not.toHaveBeenCalled()
  })

  it.each([
    ['missing accountIds', { dateFrom: '2025-01-01', dateTo: '2025-01-31' }],
    ['empty accountIds', { ...scope, accountIds: [] }],
    ['malformed date', { ...scope, dateFrom: '01/01/2025' }],
    ['non-boolean businessOnly', { ...scope, businessOnly: 'true' }],
    ['unknown key', { ...scope, token: 'secret' }],
    ['userId in body', { ...scope, userId: 'attacker' }],
    ['non-object body', ['usd']],
  ])('rejects invalid bodies with 400 without calling the service: %s', async (_label, body) => {
    const response = await post(body)
    expect(response.status).toBe(400)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect((await response.json()).data).toBeNull()
    expect(mocks.previewAccountantHandoff).not.toHaveBeenCalled()
  })

  it('rejects malformed JSON with 400', async () => {
    const response = await post('{not json')
    expect(response.status).toBe(400)
    expect(mocks.previewAccountantHandoff).not.toHaveBeenCalled()
  })

  it('requires a Clerk session and rejects tenant users without calling the service', async () => {
    mocks.auth.mockResolvedValueOnce({ userId: null })
    const anonymous = await post(scope)
    expect(anonymous.status).toBe(401)
    expect(await anonymous.json()).toEqual({ data: null, error: 'Unauthorized' })

    mocks.getUser.mockResolvedValueOnce({ publicMetadata: { role: 'tenant' } })
    const tenant = await post(scope)
    expect(tenant.status).toBe(403)
    expect(await tenant.json()).toEqual({ data: null, error: 'Forbidden' })
    expect(mocks.previewAccountantHandoff).not.toHaveBeenCalled()
  })

  it('maps FinanceExportInputError to its exact status', async () => {
    mocks.previewAccountantHandoff.mockRejectedValueOnce(new FinanceExportInputError('Record not found.', 404))
    const response = await post(scope)
    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ data: null, error: 'Record not found.' })
  })

  it('maps unexpected failures to a generic 500 without leaking the cause', async () => {
    mocks.previewAccountantHandoff.mockRejectedValueOnce(new Error('database exploded with secret'))
    const response = await post(scope)
    expect(response.status).toBe(500)
    const body = await response.text()
    expect(body).not.toContain('database exploded')
    expect(JSON.parse(body)).toEqual({
      data: null, error: 'Backoffice could not build the accountant export preview.',
    })
  })
})
