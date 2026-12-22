import { describe, expect, it } from 'vitest'
import { projectAssignmentFields, projectIdOf, projectNameOf } from './project-display'

describe('projectIdOf', () => {
  it('prefers canonical projectId when both spellings are present', () => {
    expect(projectIdOf({ projectId: 'proj-1', workspaceId: 'proj-1' })).toBe('proj-1')
  })

  it('preserves an explicit canonical null over a legacy value', () => {
    expect(projectIdOf({ projectId: null, workspaceId: 'legacy-1' })).toBeNull()
  })

  it('falls back to legacy workspaceId for pre-dualization and stored historical shapes', () => {
    expect(projectIdOf({ workspaceId: 'legacy-1' })).toBe('legacy-1')
    expect(projectIdOf({ workspaceId: null })).toBeNull()
  })

  it('returns null for missing records', () => {
    expect(projectIdOf(null)).toBeNull()
    expect(projectIdOf(undefined)).toBeNull()
    expect(projectIdOf({})).toBeNull()
  })
})

describe('projectNameOf', () => {
  it('preserves an explicit canonical null over a legacy name', () => {
    expect(projectNameOf({ projectName: null, workspaceName: 'Legacy name' })).toBeNull()
  })

  it('uses the canonical name when the legacy mirror is null', () => {
    expect(projectNameOf({ projectName: 'Canonical name', workspaceName: null })).toBe('Canonical name')
  })

  it('falls back to the legacy name only when canonical is absent', () => {
    expect(projectNameOf({ workspaceName: 'Legacy name' })).toBe('Legacy name')
    expect(projectNameOf({ workspaceName: null })).toBeNull()
  })
})

describe('projectAssignmentFields', () => {
  it('rebuilds every mirror as null when canonical null conflicts with legacy values', () => {
    expect(projectAssignmentFields({
      projectId: null,
      workspaceId: 'legacy-id',
      projectName: null,
      workspaceName: 'Legacy name',
    })).toEqual({ projectId: null, workspaceId: null, projectName: null, workspaceName: null })
  })

  it('rebuilds every mirror from canonical values when legacy values conflict', () => {
    expect(projectAssignmentFields({
      projectId: 'canonical-id',
      workspaceId: null,
      projectName: 'Canonical name',
      workspaceName: null,
    })).toEqual({
      projectId: 'canonical-id', workspaceId: 'canonical-id',
      projectName: 'Canonical name', workspaceName: 'Canonical name',
    })
  })

  it('continues to accept legacy-only live events', () => {
    expect(projectAssignmentFields({ workspaceId: 'legacy-id', workspaceName: 'Legacy name' })).toEqual({
      projectId: 'legacy-id', workspaceId: 'legacy-id',
      projectName: 'Legacy name', workspaceName: 'Legacy name',
    })
  })
})
