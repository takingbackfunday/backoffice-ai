import { describe, expect, it } from 'vitest'
import { updatedAtIso } from './rule-types'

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
