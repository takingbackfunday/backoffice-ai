import { describe, expect, it } from 'vitest'
import { projectIdOf } from './project-display'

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
