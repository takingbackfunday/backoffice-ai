import { describe, expect, it } from 'vitest'
import { buildMileageQuery } from './project-id'

describe('buildMileageQuery', () => {
  it('sends the canonical projectId filter key (never workspaceId)', () => {
    const query = buildMileageQuery({ year: '2026', projectId: 'proj-1' })
    expect(query.get('projectId')).toBe('proj-1')
    expect(query.get('workspaceId')).toBeNull()
    expect(query.get('year')).toBe('2026')
  })

  it('omits empty filters so requests stay unfiltered', () => {
    const query = buildMileageQuery({ year: '', projectId: '' })
    expect([...query.keys()]).toEqual([])
    expect(buildMileageQuery({ projectId: null }).get('projectId')).toBeNull()
  })
})
