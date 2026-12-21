import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  suggestionFindFirst: vi.fn(),
  suggestionFindMany: vi.fn(),
  suggestionUpdate: vi.fn(),
  ruleCreate: vi.fn(),
  projectFindFirst: vi.fn(),
  userPreferenceFindUnique: vi.fn(),
  transaction: vi.fn(),
  resolveRulePayee: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    ruleSuggestion: { findFirst: mocks.suggestionFindFirst, findMany: mocks.suggestionFindMany, update: mocks.suggestionUpdate },
    categorizationRule: { create: mocks.ruleCreate },
    project: { findFirst: mocks.projectFindFirst },
    userPreference: { findUnique: mocks.userPreferenceFindUnique },
    $transaction: mocks.transaction,
  },
}))
vi.mock('@/lib/rules/rule-write', () => ({
  resolveRulePayee: mocks.resolveRulePayee,
}))

import { POST } from './route'
import { GET } from '../route'

const OWNER = 'owner-1'

const ORIGINAL = { id: 'project-original', name: 'Original Co', type: 'CLIENT', accountingRole: 'STANDARD', isActive: true } as const
const NEW_PROJECT = { id: 'project-new', name: 'New Co', type: 'CLIENT', accountingRole: 'STANDARD', isActive: true } as const
const PROJECTS: Record<string, typeof ORIGINAL | typeof NEW_PROJECT> = {
  [ORIGINAL.id]: ORIGINAL,
  [NEW_PROJECT.id]: NEW_PROJECT,
}

function freshSuggestion() {
  return {
    id: 'suggestion-1',
    userId: OWNER,
    status: 'PENDING',
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'ACME' }] },
    categoryName: 'Software',
    categoryId: 'cat-1',
    payeeId: null,
    payeeName: null,
    projectId: 'project-original',
    project: { id: 'project-original', userId: OWNER },
    workspaceName: 'Original Co',
    confidence: 'high',
    impact: '3 transactions',
    reasoning: 'Same payee and description pattern',
    matchCount: 3,
    totalAmount: 120,
    sourceEdits: [],
    createdAt: new Date('2026-12-18T10:00:00.000Z'),
    updatedAt: new Date('2026-12-18T10:00:00.000Z'),
  }
}

const post = (body: unknown) => POST(new Request('http://localhost/api/rules/suggestions/suggestion-1', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}), { params: Promise.resolve({ id: 'suggestion-1' }) })

const createdData = () => mocks.ruleCreate.mock.calls[0][0].data as Record<string, unknown>

beforeEach(() => {
  vi.resetAllMocks()

  mocks.auth.mockResolvedValue({ userId: OWNER })
  mocks.suggestionFindFirst.mockImplementation(async () => freshSuggestion())
  mocks.suggestionUpdate.mockImplementation(async () => ({ ...freshSuggestion(), status: 'ACCEPTED' }))
  mocks.ruleCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'rule-1',
    priority: 50,
    setNotes: null,
    addTags: [] as string[],
    isActive: true,
    ...data,
    project: data.projectId ? { id: data.projectId, name: PROJECTS[data.projectId as string]?.name ?? 'Unknown', userId: OWNER } : null,
    categoryRef: null,
    payee: null,
  }))
  // Ownership-scoped lookup, mirroring rules POST: only the caller's own
  // projects resolve; anything else (including other users' projects) is null.
  mocks.projectFindFirst.mockImplementation(async ({ where }: { where: { id: string; userId: string } }) =>
    where.userId === OWNER ? (PROJECTS[where.id] ?? null) : null)
  mocks.userPreferenceFindUnique.mockResolvedValue({ businessType: 'freelance' })
  mocks.resolveRulePayee.mockResolvedValue({ payeeId: null, payeeName: null })
  mocks.transaction.mockImplementation(async (ops) => Promise.all(ops))
})

it('lists pending suggestions with both assignment keys, including unassigned rows', async () => {
  mocks.suggestionFindMany.mockResolvedValue([freshSuggestion(), { ...freshSuggestion(), projectId: null, project: null }])
  const { data } = await (await GET()).json()
  expect(data).toMatchObject([
    { projectId: ORIGINAL.id, workspaceId: ORIGINAL.id, projectName: 'Original Co', workspaceName: 'Original Co' },
    { projectId: null, workspaceId: null, projectName: 'Original Co' },
  ])
})

it('nulls a foreign project assignment in the live list without rewriting storage fields', async () => {
  const foreignRow = {
    ...freshSuggestion(),
    projectId: 'project-foreign',
    workspaceName: 'Victim Secret',
    project: { id: 'project-foreign', userId: 'other-owner' },
  }
  mocks.suggestionFindMany.mockResolvedValue([foreignRow])
  const storedBefore = JSON.stringify(foreignRow)
  const res = await GET()
  const json = await res.json()
  expect(res.status).toBe(200)
  expect(json.data[0]).toMatchObject({ projectId: null, projectName: null })
  expect(JSON.stringify(json)).not.toContain('Victim Secret')
  expect(JSON.stringify(json)).not.toContain('project-foreign')
  expect(JSON.stringify(foreignRow)).toBe(storedBefore)
})

describe('POST /api/rules/suggestions/[id] assignment on accept', () => {
  it('preserves the suggestion assignment when the body omits it', async () => {
    const res = await post({})
    expect(res.status).toBe(200)
    expect(mocks.ruleCreate).toHaveBeenCalledTimes(1)
    expect(createdData().projectId).toBe('project-original')
    const json = await res.json()
    expect(json.data.projectId).toBe('project-original')
    expect(json.data.workspaceId).toBe('project-original')
    expect(json.data.project).toEqual({ id: 'project-original', name: 'Original Co' })
    expect(json.data.workspace).toEqual(json.data.project)
    expect(json.data.project).not.toHaveProperty('userId')
    expect(mocks.suggestionUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'ACCEPTED' }) }),
    )
  })

  it('changes the assignment when workspaceId overrides the suggestion', async () => {
    const res = await post({ workspaceId: 'project-new' })
    expect(res.status).toBe(200)
    expect(mocks.projectFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'project-new', userId: OWNER }),
    }))
    expect(createdData().projectId).toBe('project-new')
    const json = await res.json()
    expect(json.data.projectId).toBe('project-new')
    expect(json.data.workspaceId).toBe('project-new')
  })

  it('clears the assignment when workspaceId is explicitly null', async () => {
    const res = await post({ workspaceId: null })
    expect(res.status).toBe(200)
    expect(createdData().projectId).toBeNull()
    expect(createdData().name).not.toContain('Original Co')
    const json = await res.json()
    expect(json.data.projectId).toBeNull()
    expect(json.data.workspaceId).toBeNull()
    expect(mocks.suggestionUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'ACCEPTED' }) }),
    )
  })

  it('rejects an assignment to a project the caller does not own', async () => {
    const res = await post({ workspaceId: 'project-unowned' })
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error).toMatch(/not found|does not belong/i)
    expect(mocks.ruleCreate).not.toHaveBeenCalled()
    expect(mocks.suggestionUpdate).not.toHaveBeenCalled()
  })

  it('rejects conflicting workspaceId and projectId values', async () => {
    const res = await post({ workspaceId: 'project-new', projectId: 'project-original' })
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error).toMatch(/conflict|mismatch|disagree/i)
    expect(mocks.ruleCreate).not.toHaveBeenCalled()
    expect(mocks.suggestionUpdate).not.toHaveBeenCalled()
  })

  it.each([{ projectId: 'project-new' }, { workspaceId: 'project-new', projectId: 'project-new' }])('accepts %j', async body => {
    const res = await post(body)
    expect(res.status).toBe(200)
    expect(createdData().projectId).toBe('project-new')
    const json = await res.json()
    expect(json.data).toMatchObject({
      projectId: 'project-new',
      workspaceId: 'project-new',
      project: { id: 'project-new', name: 'New Co' },
      workspace: { id: 'project-new', name: 'New Co' },
    })
    expect(json.data.project).toEqual({ id: 'project-new', name: 'New Co' })
    expect(json.data.project).not.toHaveProperty('userId')
  })

  it('asserts ownership for a canonical projectId override too', async () => {
    const res = await post({ projectId: 'project-unowned' })
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error).toMatch(/not found|does not belong/i)
    expect(mocks.ruleCreate).not.toHaveBeenCalled()
    expect(mocks.suggestionUpdate).not.toHaveBeenCalled()
  })
})
