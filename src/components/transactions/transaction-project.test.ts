import { describe, expect, it } from 'vitest'
import {
  normalizeTransactionRow,
  pickProject,
  pickProjectId,
  resolveFilterProjectId,
} from './transaction-project'

const project = { id: 'proj-1', name: 'Acme' } as never
const legacyProject = { id: 'proj-legacy', name: 'Legacy Co' } as never

describe('pickProjectId / pickProject (null wins, legacy only fills an absent canonical key)', () => {
  it('canonical value wins over a conflicting legacy value', () => {
    expect(pickProjectId({ projectId: 'proj-1', workspaceId: 'proj-legacy' })).toBe('proj-1')
    expect(pickProject({ project: project as never, workspace: legacyProject as never })).toBe(project)
  })

  it('explicit canonical null wins over a non-null legacy value', () => {
    expect(pickProjectId({ projectId: null, workspaceId: 'proj-legacy' })).toBeNull()
    expect(pickProject({ project: null, workspace: legacyProject as never })).toBeNull()
  })

  it('falls back to the legacy key when the canonical key is absent', () => {
    expect(pickProjectId({ workspaceId: 'proj-legacy' })).toBe('proj-legacy')
    expect(pickProjectId({ workspaceId: null })).toBeNull()
    expect(pickProject({ workspace: legacyProject as never })).toBe(legacyProject)
  })

  it('returns undefined when neither key is present', () => {
    expect(pickProjectId({})).toBeUndefined()
    expect(pickProject({})).toBeUndefined()
  })
})

describe('resolveFilterProjectId', () => {
  it('canonical id wins; legacy only fills an absent canonical key', () => {
    expect(resolveFilterProjectId({ projectId: 'proj-1', workspaceId: 'proj-legacy' })).toBe('proj-1')
    expect(resolveFilterProjectId({ workspaceId: 'proj-legacy' })).toBe('proj-legacy')
  })

  it('explicit canonical null/empty means no filter, ignoring legacy', () => {
    expect(resolveFilterProjectId({ projectId: null, workspaceId: 'proj-legacy' })).toBeUndefined()
    expect(resolveFilterProjectId({ projectId: '', workspaceId: 'proj-legacy' })).toBeUndefined()
    expect(resolveFilterProjectId({})).toBeUndefined()
  })
})

describe('normalizeTransactionRow', () => {
  const baseRow = () => ({
    id: 'tx-1',
    projectId: 'proj-1',
    project: project as never,
    account: { id: 'acc-1', name: 'Bank', currency: 'USD', institution: { id: 'inst-1' } },
    categoryRef: null,
    payee: null,
    receipts: [],
    splits: [],
    description: 'Coffee',
  }) as never

  it('keeps canonical fields and drops legacy mirrors', () => {
    const row = normalizeTransactionRow({
      ...(baseRow() as object),
      workspaceId: 'proj-legacy',
      workspace: legacyProject as never,
    } as never)
    expect(row.projectId).toBe('proj-1')
    expect(row.project).toBe(project)
    expect(row).not.toHaveProperty('workspaceId')
    expect(row).not.toHaveProperty('workspace')
    expect(row.description).toBe('Coffee')
  })

  it('explicit canonical nulls win over legacy mirrors', () => {
    const row = normalizeTransactionRow({
      ...(baseRow() as object),
      projectId: null,
      project: null,
      workspaceId: 'proj-legacy',
      workspace: legacyProject as never,
    } as never)
    expect(row.projectId).toBeNull()
    expect(row.project).toBeNull()
  })

  it('fills canonical fields from legacy mirrors when canonical keys are absent', () => {
    const legacyOnly = {
      id: 'tx-2',
      workspaceId: 'proj-legacy',
      workspace: legacyProject as never,
      account: { id: 'acc-1' },
      categoryRef: null,
      payee: null,
      receipts: [],
      splits: [],
    } as never
    const row = normalizeTransactionRow(legacyOnly)
    expect(row.projectId).toBe('proj-legacy')
    expect(row.project).toBe(legacyProject)
    expect(row).not.toHaveProperty('workspaceId')
  })

  it('normalizes split rows the same way', () => {
    const row = normalizeTransactionRow({
      ...(baseRow() as object),
      splits: [
        { id: 's1', projectId: null, workspaceId: 'proj-legacy', project: null, workspace: legacyProject as never },
        { id: 's2', workspaceId: 'proj-legacy', workspace: legacyProject as never },
      ],
    } as never)
    expect(row.splits?.[0]).toMatchObject({ projectId: null, project: null })
    expect(row.splits?.[0]).not.toHaveProperty('workspaceId')
    expect(row.splits?.[1]).toMatchObject({ projectId: 'proj-legacy', project: legacyProject })
  })
})
