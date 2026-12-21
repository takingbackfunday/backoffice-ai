import { describe, expect, it } from 'vitest'
import { personalProjectIdsOf } from './fmt'

describe('personalProjectIdsOf', () => {
  it('reads canonical personalProjectIds first, including an empty (cleared) list', () => {
    expect(personalProjectIdsOf({ personalProjectIds: ['p1'], personalWorkspaceIds: ['p1'] })).toEqual(['p1'])
    expect(personalProjectIdsOf({ personalProjectIds: [], personalWorkspaceIds: ['legacy-1'] })).toEqual([])
  })

  it('falls back to legacy personalWorkspaceIds and defaults to empty', () => {
    expect(personalProjectIdsOf({ personalWorkspaceIds: ['legacy-1'] })).toEqual(['legacy-1'])
    expect(personalProjectIdsOf({})).toEqual([])
    expect(personalProjectIdsOf(null)).toEqual([])
  })
})
