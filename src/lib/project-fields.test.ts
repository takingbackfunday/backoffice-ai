import { expect, it } from 'vitest'
import { AssignmentBatchCommitBodySchema, AssignmentBatchPreviewBodySchema } from './domain/review-schemas'
import { projectFilter, withOwnedProjectRelation } from './project-fields'

it('handles getAll as an unrelated SSR query parameter without bypassing the filter', () => {
  const query = { getAll: 'x', projectId: 'p' }
  expect(projectFilter(query)).toEqual({ ok: true, projectId: 'p' })
  expect(projectFilter({ ...query, workspaceId: 'other' }).ok).toBe(false)
})

it('binds batch preview and commit to the same explicit destination, preserving strict validation', () => {
  const selection = { transactionIds: ['t'] }
  const commit = {
    ...selection, previewVersion: 'v', idempotencyKey: 'a0000000-0000-4000-8000-000000000001',
    expectedVersions: { t: { updatedAt: '2026-01-01T00:00:00Z', splitRevision: 0 } },
  }
  for (const [schema, input] of [
    [AssignmentBatchPreviewBodySchema, selection],
    [AssignmentBatchCommitBodySchema, commit],
  ] as const) {
    expect(schema.parse({ ...input, workspaceId: 'p', projectId: undefined })).toEqual({ ...input, projectId: 'p' })
    expect(schema.parse({ ...input, workspaceId: null })).toEqual({ ...input, projectId: null })
    expect(schema.safeParse({ ...input, workspaceId: 'p', projectId: null }).success).toBe(false)
    expect(schema.safeParse(input).success).toBe(false)
    expect(schema.safeParse({ ...input, projectId: 'p', unexpected: true }).success).toBe(false)
  }
})

it('preserves owned relations and nulls foreign or unverifiable relations in both mirrors', () => {
  const owned = { id: 'tx', projectId: 'p', project: { id: 'p', userId: 'owner', name: 'Owned' } }
  expect(withOwnedProjectRelation('owner', owned)).toMatchObject({
    projectId: 'p', workspaceId: 'p', project: owned.project, workspace: owned.project,
  })

  for (const project of [{ id: 'p', userId: 'other', name: 'Foreign' }, { id: 'p', name: 'Unknown' },
    { id: 'different', userId: 'owner' }, null, undefined]) {
    const result = withOwnedProjectRelation('owner', { ...owned, project })
    expect(result).toMatchObject({ projectId: null, workspaceId: null, project: null, workspace: null })
  }
})
