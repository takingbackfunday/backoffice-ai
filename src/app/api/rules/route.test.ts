import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  ruleFindMany: vi.fn(),
  ruleCreate: vi.fn(),
  projectFindFirst: vi.fn(),
  resolveRulePayee: vi.fn(),
  conflictsForSavedRule: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    categorizationRule: { findMany: mocks.ruleFindMany, create: mocks.ruleCreate },
    project: { findFirst: mocks.projectFindFirst },
  },
}))
vi.mock('@/lib/rules/rule-write', () => ({
  resolveRulePayee: mocks.resolveRulePayee,
  conflictsForSavedRule: mocks.conflictsForSavedRule,
}))
vi.mock('@/lib/business-type', () => ({
  assignmentSelect: {},
  assertAssignmentAllowed: () => {},
  getUserBusinessType: async () => 'freelance',
  BusinessTypeError: class BusinessTypeError extends Error {},
}))

import { GET, POST } from './route'

const PROJECT = { id: 'proj-1', name: 'Acme', userId: 'owner-1' }
const PUBLIC_PROJECT = { id: 'proj-1', name: 'Acme' }

function storedRule(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rule-1',
    userId: 'owner-1',
    name: 'ACME → Software',
    priority: 50,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'ACME' }] },
    categoryName: 'Software',
    categoryId: 'cat-1',
    payeeId: null,
    projectId: 'proj-1',
    setNotes: null,
    addTags: [] as string[],
    isActive: true,
    createdAt: new Date('2026-12-18T10:00:00.000Z'),
    updatedAt: new Date('2026-12-18T10:00:00.000Z'),
    project: PROJECT,
    categoryRef: null,
    payee: null,
    ...overrides,
  }
}

const body = (extra: Record<string, unknown>) => ({
  name: 'ACME → Software',
  conditions: { all: [{ field: 'description', operator: 'contains', value: 'ACME' }] },
  categoryName: 'Software',
  ...extra,
})

const post = (payload: unknown) => POST(new Request('http://localhost/api/rules', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
}))

const createdData = () => mocks.ruleCreate.mock.calls[0][0].data as Record<string, unknown>

beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'owner-1' })
  mocks.ruleFindMany.mockResolvedValue([storedRule()])
  mocks.ruleCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    ...storedRule(),
    ...data,
    project: data.projectId ? PROJECT : null,
    categoryRef: null,
    payee: null,
  }))
  mocks.projectFindFirst.mockImplementation(async ({ where }: { where: { id: string; userId: string } }) =>
    where.userId === 'owner-1' && where.id === 'proj-1' ? { id: 'proj-1', name: 'Acme', type: 'CLIENT', accountingRole: 'STANDARD', isActive: true } : null)
  mocks.resolveRulePayee.mockResolvedValue({ payeeId: null })
  mocks.conflictsForSavedRule.mockResolvedValue([])
})

describe('GET /api/rules dual assignment output', () => {
  it('emits canonical project fields beside their legacy mirrors (including nulls)', async () => {
    mocks.ruleFindMany.mockResolvedValue([storedRule(), storedRule({ id: 'rule-2', projectId: null, project: null })])
    const res = await GET()
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.meta.count).toBe(2)
    expect(json.data).toMatchObject([
      { projectId: 'proj-1', workspaceId: 'proj-1', project: PUBLIC_PROJECT, workspace: PUBLIC_PROJECT },
      { projectId: null, workspaceId: null, project: null, workspace: null },
    ])
    // Preexisting public shape: exactly {id, name}, no owner field leaked.
    expect(json.data[0].project).toEqual(PUBLIC_PROJECT)
    expect(json.data[0].workspace).toEqual(PUBLIC_PROJECT)
    expect(json.data[0].project).not.toHaveProperty('userId')
  })

  it('nulls a foreign project relation without rewriting the stored row', async () => {
    mocks.ruleFindMany.mockResolvedValue([storedRule({
      projectId: 'proj-foreign',
      project: { id: 'proj-foreign', name: 'Victim Secret', userId: 'other-owner' },
    })])
    const res = await GET()
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.data[0]).toMatchObject({ projectId: null, project: null })
    expect(JSON.stringify(json)).not.toContain('Victim Secret')
    expect(JSON.stringify(json)).not.toContain('proj-foreign')
  })
})

describe('POST /api/rules project assignment aliases', () => {
  it('accepts the canonical projectId and emits dual output', async () => {
    const res = await post(body({ projectId: 'proj-1' }))
    expect(res.status).toBe(201)
    expect(createdData().projectId).toBe('proj-1')
    expect(createdData()).not.toHaveProperty('workspaceId')
    const json = await res.json()
    expect(json.data).toMatchObject({
      projectId: 'proj-1', workspaceId: 'proj-1', project: PUBLIC_PROJECT, workspace: PUBLIC_PROJECT,
    })
    expect(json.data.project).toEqual(PUBLIC_PROJECT)
    expect(json.data.workspace).toEqual(PUBLIC_PROJECT)
    expect(json.data.project).not.toHaveProperty('userId')
  })

  it('still accepts the legacy workspaceId alias for older clients', async () => {
    const res = await post(body({ workspaceId: 'proj-1' }))
    expect(res.status).toBe(201)
    expect(createdData().projectId).toBe('proj-1')
  })

  it('accepts both spellings when they agree', async () => {
    const res = await post(body({ projectId: 'proj-1', workspaceId: 'proj-1' }))
    expect(res.status).toBe(201)
    expect(createdData().projectId).toBe('proj-1')
  })

  it('rejects conflicting projectId/workspaceId values without writing', async () => {
    const res = await post(body({ projectId: 'proj-1', workspaceId: 'proj-other' }))
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error).toMatch(/conflict/i)
    expect(mocks.ruleCreate).not.toHaveBeenCalled()
  })

  it('rejects a project the caller does not own (canonical field)', async () => {
    const res = await post(body({ projectId: 'proj-unowned' }))
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error).toMatch(/not found|does not belong/i)
    expect(mocks.ruleCreate).not.toHaveBeenCalled()
    expect(mocks.projectFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'proj-unowned', userId: 'owner-1' }),
    }))
  })

  it('defaults to an unassigned rule when no assignment field is sent', async () => {
    const res = await post(body({}))
    expect(res.status).toBe(201)
    expect(createdData().projectId).toBeNull()
  })
})
