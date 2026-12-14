import { describe, expect, it } from 'vitest'
import { getEntityLabel, getTerminology, getVendorLabel } from '@/lib/terminology'

describe('terminology (T30)', () => {
  it('has no legacy both mode and does not default null to personal', () => {
    expect(getTerminology(null)).toBeNull()
    expect(getTerminology(undefined)).toBeNull()
    expect(getTerminology('freelance')?.sidebarSectionLabel).toBe('Clients')
    expect(getTerminology('property')?.sidebarSectionLabel).toBe('Properties')
    expect(getTerminology('personal')?.sidebarSectionLabel).toBe('Projects')
    // 'both' is not a valid type at runtime.
    expect(getTerminology('both' as never)).toBeNull()
  })

  it('labels entities from workspace type with business context', () => {
    expect(getEntityLabel('CLIENT', 'freelance')).toBe('Client')
    expect(getEntityLabel('PROPERTY')).toBe('Property')
    expect(getEntityLabel('OTHER', 'personal')).toBe('Project')
    expect(getEntityLabel('OTHER', 'property')).toBe('Overhead')
    expect(getVendorLabel('CLIENT')).toBe('Subcontractor')
    expect(getVendorLabel('OTHER')).toBe('Vendor')
  })
})
