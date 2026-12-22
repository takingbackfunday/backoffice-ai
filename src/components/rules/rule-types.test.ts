import { describe, expect, it } from 'vitest'
import { updatedAtIso, userRuleToLike, type UserRule } from './rule-types'

describe('updatedAtIso', () => {
  it('normalizes a Date to ISO', () => {
    expect(updatedAtIso(new Date('2026-12-18T10:00:00.123Z'))).toBe('2026-12-18T10:00:00.123Z')
  })

  it('normalizes an ISO string through Date parsing (offsets included)', () => {
    expect(updatedAtIso('2026-12-18T12:00:00+02:00')).toBe('2026-12-18T10:00:00.000Z')
    expect(updatedAtIso('2026-12-18T10:00:00.000Z')).toBe('2026-12-18T10:00:00.000Z')
  })

  it('returns undefined for missing or unparseable values so CAS is skipped', () => {
    expect(updatedAtIso(undefined)).toBeUndefined()
    expect(updatedAtIso(null)).toBeUndefined()
    expect(updatedAtIso('')).toBeUndefined()
    expect(updatedAtIso('not-a-date')).toBeUndefined()
    expect(updatedAtIso(new Date('junk'))).toBeUndefined()
  })
})

function ruleFixture(overrides: Partial<UserRule> = {}): UserRule {
  return {
    id: 'rule-1',
    name: 'ACME → Software',
    priority: 50,
    categoryName: 'Software',
    categoryId: 'cat-1',
    categoryRef: null,
    payeeId: null,
    payee: null,
    workspace: null,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'ACME' }] },
    isActive: true,
    ...overrides,
  }
}

describe('userRuleToLike project assignment', () => {
  it('prefers the canonical projectId over the legacy workspaceId', () => {
    const like = userRuleToLike(ruleFixture({
      projectId: 'proj-canonical',
      workspaceId: 'proj-legacy',
      project: { id: 'proj-canonical', name: 'Acme' },
    }))
    expect(like.workspaceId).toBe('proj-canonical')
  })

  it('falls back to workspaceId for legacy-only shapes', () => {
    const like = userRuleToLike(ruleFixture({ workspaceId: 'proj-legacy' }))
    expect(like.workspaceId).toBe('proj-legacy')
  })

  it('maps an unassigned rule to null', () => {
    expect(userRuleToLike(ruleFixture()).workspaceId).toBeNull()
  })
})
